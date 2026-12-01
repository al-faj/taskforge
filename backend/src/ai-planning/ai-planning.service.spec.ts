import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  AiPlanningDraftStatus,
  AiPlanningVersionSource,
  ProjectStatus,
  Prisma,
  Role,
  TaskPriority,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AiPlanningService } from './ai-planning.service.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const otherOrganizationId = '22222222-2222-4222-8222-222222222222';
const projectId = '33333333-3333-4333-8333-333333333333';
const draftId = '44444444-4444-4444-8444-444444444444';
const userId = '55555555-5555-4555-8555-555555555555';

const plannerDocument = {
  schemaVersion: 1 as const,
  tasks: [
    {
      ref: 'A', title: 'Foundation', description: null, priority: TaskPriority.HIGH,
      dueDate: null, checklist: [{ content: 'Review' }],
      subtasks: [{
        ref: 'A-1', title: 'Child', description: null, priority: TaskPriority.MEDIUM,
        dueDate: null, checklist: [],
      }],
    },
    {
      ref: 'B', title: 'Delivery', description: 'Ship it', priority: TaskPriority.MEDIUM,
      dueDate: '2026-12-01T10:00:00.000Z', checklist: [], subtasks: [],
    },
  ],
  dependencies: [{ taskRef: 'B', blockingTaskRef: 'A' }],
};

function setup(options: {
  provider?: string;
  role?: Role | null;
  projectMember?: boolean;
} = {}) {
  const role = options.role === undefined ? Role.ADMIN : options.role;
  const state = {
    id: draftId,
    organizationId,
    projectId,
    createdById: userId,
    status: AiPlanningDraftStatus.DRAFT,
    requirements: 'Plan the project',
    currentVersion: 1,
    approvalIdempotencyKey: null as string | null,
    approvedTaskIds: null as string[] | null,
    approvedAt: null as Date | null,
    createdAt: new Date('2026-11-30T00:00:00.000Z'),
    updatedAt: new Date('2026-11-30T00:00:00.000Z'),
    versions: [{ document: plannerDocument }],
  };

  const organizationMember = {
    findUnique: vi.fn().mockImplementation(async () => role ? { role } : null),
  };
  const project = {
    findUnique: vi.fn().mockResolvedValue({ id: projectId, status: ProjectStatus.ACTIVE }),
  };
  const projectMember = {
    findFirst: vi.fn().mockResolvedValue(options.projectMember === false ? null : { id: 'member' }),
  };
  const aiPlanningDraft = {
    findFirst: vi.fn().mockImplementation(async ({ where }) =>
      where.id === state.id && where.organizationId === state.organizationId ? { ...state } : null),
    create: vi.fn().mockResolvedValue({ id: draftId }),
    findUniqueOrThrow: vi.fn().mockImplementation(async () => ({ ...state })),
    findMany: vi.fn().mockImplementation(async () => [{ ...state }]),
    updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
      if (where.status !== undefined && where.status !== state.status) {
        return { count: 0 };
      }
      if (where.currentVersion !== undefined && where.currentVersion !== state.currentVersion) {
        return { count: 0 };
      }
      if (
        where.approvalIdempotencyKey !== undefined &&
        where.approvalIdempotencyKey !== state.approvalIdempotencyKey
      ) {
        return { count: 0 };
      }
      if (data.currentVersion?.increment) {
        state.currentVersion += data.currentVersion.increment;
      }
      if (data.approvalIdempotencyKey !== undefined) {
        state.approvalIdempotencyKey = data.approvalIdempotencyKey;
      }
      if (data.status === AiPlanningDraftStatus.APPROVED) {
        state.status = data.status;
        state.approvedTaskIds = data.approvedTaskIds;
        state.approvedAt = data.approvedAt;
      }
      return { count: 1 };
    }),
  };
  const aiPlanningDraftVersion = {
    create: vi.fn().mockImplementation(async ({ data }) => {
      state.versions = [{ document: data.document }];
      return { id: 'version', ...data };
    }),
    findMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
  const aiPlanningJob = {
    findFirst: vi.fn().mockResolvedValue(null),
    findMany: vi.fn().mockResolvedValue([]),
  };
  const queryRaw = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
    const query = strings.join(' ');
    if (query.includes('FROM "Project"')) {
      return [{ id: projectId, status: ProjectStatus.ACTIVE }];
    }
    if (query.includes('FROM "OrganizationMember"')) {
      return role ? [{ role }] : [];
    }
    if (query.includes('FROM "ProjectMember"')) {
      return options.projectMember === false ? [] : [{ id: 'member' }];
    }
    if (query.includes('FROM "AiPlanningDraft"')) return [{ id: draftId }];
    return [];
  });
  const tx = {
    organizationMember,
    project,
    projectMember,
    aiPlanningDraft,
    aiPlanningDraftVersion,
    aiPlanningJob,
    $queryRaw: queryRaw,
  };
  let transactionTail = Promise.resolve();
  const transaction = vi.fn().mockImplementation((callback) => {
    const result = transactionTail.then(() => callback(tx));
    transactionTail = result.then(() => undefined, () => undefined);
    return result;
  });
  const prisma = {
    ...tx,
    $transaction: transaction,
  };
  let nextTask = 0;
  const tasks = {
    createAuthorizedInTransaction: vi.fn().mockImplementation(async () => ({ id: `task-${++nextTask}` })),
    createChecklistItemsInTransaction: vi.fn().mockResolvedValue([]),
  };
  const dependencies = {
    addAuthorizedInTransaction: vi.fn().mockResolvedValue({}),
  };
  const config = {
    get: vi.fn().mockReturnValue(options.provider ?? 'mock'),
  };
  const service = new AiPlanningService(
    prisma as never,
    config as never,
    tasks as never,
    dependencies as never,
  );
  return { service, prisma, tx, state, tasks, dependencies, config };
}

describe('AI planning service', () => {
  it('is inaccessible and does not touch the database when disabled by default', async () => {
    const { service, prisma } = setup({ provider: 'disabled' });
    await expect(service.get(userId, organizationId, draftId)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiPlanningDraft.findFirst).not.toHaveBeenCalled();
  });

  it('creates a tenant-scoped draft and initial validated version', async () => {
    const { service, tx } = setup();
    await service.create(userId, {
      organizationId,
      projectId,
      requirements: '  Plan the project  ',
      document: JSON.stringify(plannerDocument),
    });
    expect(tx.aiPlanningDraft.create).toHaveBeenCalledWith({ data: {
      organizationId, projectId, createdById: userId, requirements: 'Plan the project',
    } });
    expect(tx.aiPlanningDraftVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: 1, source: AiPlanningVersionSource.CREATED }),
    });
  });

  it('does not retrieve a draft through another tenant scope', async () => {
    const { service, prisma } = setup();
    await expect(service.get(userId, otherOrganizationId, draftId)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiPlanningDraft.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: draftId, organizationId: otherOrganizationId },
    }));
  });

  it('lists only the requested tenant project with a bounded result size', async () => {
    const { service, prisma } = setup();
    const result = await service.list(userId, {
      organizationId,
      projectId,
      first: 25,
    });
    expect(result).toHaveLength(1);
    expect(prisma.aiPlanningDraft.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId, projectId },
        take: 25,
      }),
    );
    await expect(
      service.list(userId, { organizationId, projectId, first: 101 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects employees, outsiders, and managers outside the project', async () => {
    await expect(setup({ role: Role.EMPLOYEE }).service.get(userId, organizationId, draftId))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup({ role: null }).service.get(userId, organizationId, draftId))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup({ role: Role.MANAGER, projectMember: false }).service.get(userId, organizationId, draftId))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('uses optimistic version checks and retains only the configured version window', async () => {
    const { service, tx, state } = setup();
    await service.update(userId, {
      organizationId,
      draftId,
      expectedVersion: 1,
      document: JSON.stringify(plannerDocument),
    });
    expect(state.currentVersion).toBe(2);
    expect(tx.aiPlanningDraftVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, version: true } }),
    );
    await expect(service.update(userId, {
      organizationId,
      draftId,
      expectedVersion: 1,
      document: JSON.stringify(plannerDocument),
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('approves tasks, subtasks, checklists, dependencies, activity/outbox helpers atomically', async () => {
    const { service, tasks, dependencies, tx, state } = setup();
    const result = await service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'approval-1',
    });
    expect(result).toEqual({
      draftId,
      taskIds: ['task-1', 'task-2', 'task-3'],
      alreadyApproved: false,
    });
    expect(tasks.createAuthorizedInTransaction).toHaveBeenCalledTimes(3);
    expect(tasks.createChecklistItemsInTransaction).toHaveBeenCalledTimes(3);
    expect(dependencies.addAuthorizedInTransaction).toHaveBeenCalledOnce();
    expect(tx.aiPlanningDraft.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: AiPlanningDraftStatus.APPROVED }),
    }));
    expect(state.status).toBe(AiPlanningDraftStatus.APPROVED);
  });

  it('serializes concurrent approval and returns the committed result idempotently', async () => {
    const { service, tasks } = setup();
    const input = { organizationId, draftId, expectedVersion: 1, idempotencyKey: 'same-key' };
    const results = await Promise.all([
      service.approve(userId, input),
      service.approve(userId, input),
    ]);
    expect(results.map(({ alreadyApproved }) => alreadyApproved).sort((left, right) => Number(left) - Number(right))).toEqual([false, true]);
    expect(tasks.createAuthorizedInTransaction).toHaveBeenCalledTimes(3);
    await expect(service.approve(userId, { ...input, idempotencyKey: 'different-key' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('does not mark the draft approved when task creation fails', async () => {
    const { service, tasks, tx, state } = setup();
    tasks.createAuthorizedInTransaction.mockRejectedValueOnce(new Error('task write failed'));
    await expect(service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'approval-1',
    })).rejects.toThrow('task write failed');
    expect(
      tx.aiPlanningDraft.updateMany.mock.calls.some(
        ([{ data }]) => data.status === AiPlanningDraftStatus.APPROVED,
      ),
    ).toBe(false);
    expect(state.status).toBe(AiPlanningDraftStatus.DRAFT);
  });

  it('rejects an empty draft before creating tasks', async () => {
    const { service, state, tasks } = setup();
    state.versions = [{ document: { schemaVersion: 1, tasks: [], dependencies: [] } }];
    await expect(service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'approval-empty',
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(tasks.createAuthorizedInTransaction).not.toHaveBeenCalled();
  });

  it('rejects approval while an AI job is active', async () => {
    const { service, tx, tasks } = setup();
    tx.aiPlanningJob.findFirst.mockResolvedValueOnce({ id: 'active-job' });
    await expect(service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'approval-active-job',
    })).rejects.toThrow('Planning draft has an active AI job');
    expect(tasks.createAuthorizedInTransaction).not.toHaveBeenCalled();
  });

  it('maps approval idempotency uniqueness conflicts without creating tasks', async () => {
    const { service, tx, tasks } = setup();
    tx.aiPlanningDraft.updateMany.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'duplicate-key',
    })).rejects.toThrow('Approval idempotency key is already in use');
    expect(tasks.createAuthorizedInTransaction).not.toHaveBeenCalled();
  });

  it('retries serialization conflicts and returns a stable conflict after exhaustion', async () => {
    const retried = setup();
    retried.prisma.$transaction
      .mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('retry', {
        code: 'P2034', clientVersion: 'test',
      }));
    await expect(retried.service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'retry-key',
    })).resolves.toEqual(expect.objectContaining({ alreadyApproved: false }));
    expect(retried.prisma.$transaction).toHaveBeenCalledTimes(2);

    const exhausted = setup();
    exhausted.prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('retry', {
        code: 'P2034', clientVersion: 'test',
      }),
    );
    await expect(exhausted.service.approve(userId, {
      organizationId, draftId, expectedVersion: 1, idempotencyKey: 'retry-exhausted',
    })).rejects.toThrow('Concurrent planning update detected; refresh and try again');
    expect(exhausted.prisma.$transaction).toHaveBeenCalledTimes(3);
  });
});
