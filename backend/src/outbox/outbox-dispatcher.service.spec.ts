import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { OutboxDispatcherService } from './outbox-dispatcher.service.js';

const EVENT = {
  id: 'outbox-1',
  eventType: 'TASK_CREATED',
  payload: {
    eventId: 'created-task-1',
    organizationId: 'org-1',
    taskId: 'task-1',
    actorId: 'user-1',
    eventType: 'TASK_CREATED',
    occurredAt: '2026-10-22T00:00:00.000Z',
  },
  attempts: 0,
};

function setup() {
  const events = [EVENT];

  const tx = {
    $queryRaw: vi.fn().mockImplementation(async () => events),
    outboxEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const prisma = {
    $transaction: vi.fn().mockImplementation(async (callback) =>
      callback(tx),
    ),
    outboxEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    aiPlanningJob: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const queuesService = {
    enqueueTaskEvent: vi.fn().mockResolvedValue({ id: 'task-event-job-1' }),
  };
  const aiQueue = {
    enqueue: vi.fn().mockResolvedValue({ id: 'ai-planner-job-1' }),
  };
  const aiRecovery = {
    publicationExhausted: vi.fn().mockResolvedValue(undefined),
  };

  const service = new OutboxDispatcherService(
    prisma as never,
    queuesService as never,
    aiQueue as never,
    aiRecovery as never,
  );

  return { service, prisma, tx, queuesService, aiQueue, aiRecovery };
}

describe('OutboxDispatcherService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('claims pending events using SKIP LOCKED', async () => {
    const { service, tx } = setup();

    await service.dispatchBatch();

    expect(tx.$queryRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        strings: expect.any(Array),
      }),
    );

    const query = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.sql).toContain('"publishedAt" IS NULL');
  });

  it('publishes a valid task event and marks the outbox row published', async () => {
    const { service, queuesService, prisma } = setup();

    await service.dispatchBatch();

    expect(queuesService.enqueueTaskEvent).toHaveBeenCalledWith(
      EVENT.payload,
    );

    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: EVENT.id,
        lockedBy: expect.any(String),
        publishedAt: null,
      },
      data: {
        publishedAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
  });

  it('schedules a retry when queue publication succeeds but marking the outbox event published fails', async () => {
    const { service, queuesService, prisma } = setup();

    prisma.outboxEvent.updateMany
      .mockRejectedValueOnce(new Error('Database temporarily unavailable'));

    await service.dispatchBatch();

    expect(queuesService.enqueueTaskEvent).toHaveBeenCalledWith(
      EVENT.payload,
    );

    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledTimes(2);

    expect(prisma.outboxEvent.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: EVENT.id,
        lockedBy: expect.any(String),
        publishedAt: null,
      },
      data: {
        publishedAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });

    expect(prisma.outboxEvent.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          id: EVENT.id,
          lockedBy: expect.any(String),
          publishedAt: null,
        },
        data: expect.objectContaining({
          attempts: { increment: 1 },
          nextAttemptAt: expect.any(Date),
          lockedAt: null,
          lockedBy: null,
          lastError: 'Database temporarily unavailable',
        }),
      }),
    );
  });

  it('records a queue failure and schedules a retry', async () => {
    const { service, queuesService, prisma } = setup();

    queuesService.enqueueTaskEvent.mockRejectedValue(
      new Error('Redis unavailable'),
    );

    await service.dispatchBatch();

    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: EVENT.id,
        lockedBy: expect.any(String),
        publishedAt: null,
      },
      data: {
        attempts: { increment: 1 },
        nextAttemptAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
        lastError: 'Redis unavailable',
      },
    });
  });

  it('marks an event as exhausted after the final retry', async () => {
    const { service, queuesService, prisma, tx } = setup();

    tx.$queryRaw.mockResolvedValue([{ ...EVENT, attempts: 9 }]);
    queuesService.enqueueTaskEvent.mockRejectedValue(
      new Error('Redis unavailable'),
    );

    await service.dispatchBatch();

    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: EVENT.id,
        lockedBy: expect.any(String),
        publishedAt: null,
      },
      data: expect.objectContaining({
        attempts: { increment: 1 },
        lastError: '[EXHAUSTED 10/10] Redis unavailable',
      }),
    });
  });

  it('does not publish an invalid event payload and records the failure', async () => {
    const { service, queuesService, prisma, tx } = setup();

    tx.$queryRaw.mockResolvedValue([
      {
        ...EVENT,
        payload: { eventId: 'missing-required-fields' },
      },
    ]);

    await service.dispatchBatch();

    expect(queuesService.enqueueTaskEvent).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: expect.stringContaining('invalid event payload'),
        }),
      }),
    );
  });

  it('strictly routes identifiers-only AI events to the isolated queue', async () => {
    const { service, tx, aiQueue, queuesService, prisma } = setup();
    tx.$queryRaw.mockResolvedValue([{
      ...EVENT,
      eventType: 'AI_PLANNING_JOB_REQUESTED',
      payload: {
        jobId: '11111111-1111-4111-8111-111111111111',
        organizationId: '22222222-2222-4222-8222-222222222222',
      },
    }]);

    await service.dispatchBatch();

    expect(aiQueue.enqueue).toHaveBeenCalledWith({
      jobId: '11111111-1111-4111-8111-111111111111',
      organizationId: '22222222-2222-4222-8222-222222222222',
    });
    expect(queuesService.enqueueTaskEvent).not.toHaveBeenCalled();
    expect(prisma.aiPlanningJob.updateMany).toHaveBeenCalledWith({
      where: {
        id: '11111111-1111-4111-8111-111111111111',
        organizationId: '22222222-2222-4222-8222-222222222222',
        status: 'PENDING',
      },
      data: { status: 'QUEUED' },
    });
  });

  it('rejects AI outbox payloads containing confidential or extra fields', async () => {
    const { service, tx, aiQueue, prisma } = setup();
    tx.$queryRaw.mockResolvedValue([{
      ...EVENT,
      eventType: 'AI_PLANNING_JOB_REQUESTED',
      payload: {
        jobId: '11111111-1111-4111-8111-111111111111',
        organizationId: '22222222-2222-4222-8222-222222222222',
        instruction: 'must not enter Redis',
      },
    }]);

    await service.dispatchBatch();

    expect(aiQueue.enqueue).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: 'AI queue publication failed',
        }),
      }),
    );
  });

  it('fails and releases an unattempted AI job after publication exhaustion', async () => {
    const { service, tx, aiQueue, aiRecovery } = setup();
    tx.$queryRaw.mockResolvedValue([{
      ...EVENT,
      attempts: 9,
      eventType: 'AI_PLANNING_JOB_REQUESTED',
      payload: {
        jobId: '11111111-1111-4111-8111-111111111111',
        organizationId: '22222222-2222-4222-8222-222222222222',
      },
    }]);
    aiQueue.enqueue.mockRejectedValue(new Error('private redis detail'));

    await service.dispatchBatch();

    expect(aiRecovery.publicationExhausted).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    );
  });

  it('does not start a second batch while one is running', async () => {
    const { service, prisma, tx } = setup();

    let releaseQuery: (() => void) | undefined;
    tx.$queryRaw.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseQuery = () => resolve([]);
        }),
    );

    const first = service.dispatchBatch();

    await Promise.resolve();

    const second = service.dispatchBatch();

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    releaseQuery?.();
    await Promise.all([first, second]);
  });

  it('releases locks for claimed events left unprocessed during shutdown', async () => {
    const { service, prisma, tx, queuesService } = setup();

    const secondEvent = {
      ...EVENT,
      id: 'outbox-2',
      payload: {
        ...EVENT.payload,
        eventId: 'created-task-2',
        taskId: 'task-2',
      },
    };

    tx.$queryRaw.mockResolvedValue([EVENT, secondEvent]);

    let releaseFirstPublish: (() => void) | undefined;
    queuesService.enqueueTaskEvent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirstPublish = () => resolve({ id: 'task-event-job-1' });
        }),
    );

    const dispatch = service.dispatchBatch();

    // Wait until the first event is being published.
    for (let i = 0; i < 20 && !releaseFirstPublish; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(releaseFirstPublish).toBeDefined();

    const shutdown = service.onModuleDestroy();
    releaseFirstPublish?.();

    await Promise.all([dispatch, shutdown]);

    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['outbox-2'] },
        lockedBy: expect.any(String),
        publishedAt: null,
      },
      data: {
        lockedAt: null,
        lockedBy: null,
      },
    });

    expect(queuesService.enqueueTaskEvent).toHaveBeenCalledTimes(1);
  });

  it('stops polling when the module is destroyed', async () => {
    const { service } = setup();

    service.onModuleInit();
    await service.onModuleDestroy();

    await service.dispatchBatch();

    expect(service['stopped']).toBe(true);
  });
});

describe('outbox shutdown deadline', () => {
  it('fails shutdown within the deadline when publication hangs', async () => {
    vi.useFakeTimers();

    try {
      const { service, tx } = setup();

      tx.$queryRaw.mockReturnValueOnce(
        new Promise(() => undefined),
      );

      void service.dispatchBatch();

      const shutdown = service.onModuleDestroy();

      const assertion = expect(shutdown).rejects.toThrow(
        'Outbox dispatcher shutdown deadline exceeded',
      );

      await vi.advanceTimersByTimeAsync(5000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
