import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { QueuesService } from '../queues/queues.service.js';
import { OutboxDispatcherService } from '../outbox/outbox-dispatcher.service.js';
import type { GitHubWebhookQueueService } from './github-webhook-queue.service.js';
import { GITHUB_WEBHOOK_EVENT } from './github-webhook-keyring.js';

describe('GitHub transactional outbox routing', () => {
  const payload = {
    deliveryId: '11111111-1111-4111-8111-111111111111',
    organizationId: '22222222-2222-4222-8222-222222222222',
  };

  const event = {
    id: 'outbox-event-1',
    eventType: GITHUB_WEBHOOK_EVENT,
    payload,
    attempts: 0,
  };

  const tx = {
    $queryRaw: vi.fn(),
    outboxEvent: {
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
    outboxEvent: {
      updateMany: vi.fn(),
    },
  };

  const taskQueue = {
    enqueueTaskEvent: vi.fn(),
  };

  const githubQueue = {
    enqueue: vi.fn(),
  };

  let service: OutboxDispatcherService;

  beforeEach(() => {
    vi.resetAllMocks();

    tx.$queryRaw.mockResolvedValue([event]);
    tx.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
    prisma.outboxEvent.updateMany.mockResolvedValue({ count: 1 });

    prisma.$transaction.mockImplementation(
      (callback: (transaction: typeof tx) => unknown) =>
        callback(tx),
    );

    service = new OutboxDispatcherService(
      prisma as unknown as PrismaService,
      taskQueue as unknown as QueuesService,
      undefined,
      undefined,
      githubQueue as unknown as GitHubWebhookQueueService,
    );
  });

  it('routes GitHub events to the dedicated queue', async () => {
    await expect(service.dispatchBatch()).resolves.toBe(1);

    expect(githubQueue.enqueue).toHaveBeenCalledWith(payload);
    expect(taskQueue.enqueueTaskEvent).not.toHaveBeenCalled();
  });

  it('marks publication only after successful queue insertion', async () => {
    await service.dispatchBatch();

    expect(prisma.outboxEvent.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          publishedAt: expect.any(Date),
          lockedAt: null,
          lockedBy: null,
        }),
      }));

    expect(githubQueue.enqueue.mock.invocationCallOrder[0]!)
      .toBeLessThan(
        prisma.outboxEvent.updateMany.mock.invocationCallOrder[0]!,
      );
  });

  it('retries failed queue publication with sanitized errors', async () => {
    githubQueue.enqueue.mockRejectedValue(
      new Error('synthetic-private-redis-credential'),
    );

    await service.dispatchBatch();

    expect(prisma.outboxEvent.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          attempts: { increment: 1 },
          nextAttemptAt: expect.any(Date),
          lastError: 'GitHub webhook queue publication failed',
        }),
      }));

    expect(
      JSON.stringify(prisma.outboxEvent.updateMany.mock.calls),
    ).not.toContain('synthetic-private-redis-credential');
  });

  it('rejects malformed or sensitive outbox payloads', async () => {
    tx.$queryRaw.mockResolvedValue([{
      ...event,
      payload: {
        ...payload,
        raw: 'private-payload',
      },
    }]);

    await service.dispatchBatch();

    expect(githubQueue.enqueue).not.toHaveBeenCalled();
    expect(taskQueue.enqueueTaskEvent).not.toHaveBeenCalled();
  });

  it('does not mark an exhausted publication as successful', async () => {
    tx.$queryRaw.mockResolvedValue([{
      ...event,
      attempts: 9,
    }]);

    githubQueue.enqueue.mockRejectedValue(
      new Error('synthetic-secret'),
    );

    await service.dispatchBatch();

    expect(prisma.outboxEvent.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          lastError:
            '[EXHAUSTED 10/10] GitHub webhook queue publication failed',
        }),
      }));
  });
});
