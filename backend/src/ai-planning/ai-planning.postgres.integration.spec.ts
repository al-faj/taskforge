import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Role, TaskPriority } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemberManagementService } from '../organizations/member-management.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TaskDependenciesService } from '../tasks/task-dependencies.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { AiPlanningService } from './ai-planning.service.js';

const enabled = process.env.RUN_AI_PLANNING_DB_INTEGRATION === '1';

const document = {
  schemaVersion: 1 as const,
  tasks: [
    {
      ref: 'root-a',
      title: 'Root A',
      description: null,
      priority: TaskPriority.HIGH,
      dueDate: null,
      checklist: [{ content: 'Check A' }],
      subtasks: [
        {
          ref: 'sub-a',
          title: 'Sub A',
          description: null,
          priority: TaskPriority.MEDIUM,
          dueDate: null,
          checklist: [],
        },
      ],
    },
    {
      ref: 'root-b',
      title: 'Root B',
      description: null,
      priority: TaskPriority.MEDIUM,
      dueDate: null,
      checklist: [],
      subtasks: [],
    },
  ],
  dependencies: [{ taskRef: 'root-b', blockingTaskRef: 'root-a' }],
};

describe.skipIf(!enabled)('AI planning isolated PostgreSQL integration', () => {
  let prisma: PrismaService;
  let service: AiPlanningService;
  let memberManagement: MemberManagementService;
  const organizationIds: string[] = [];
  const userIds: string[] = [];
  let userId: string;
  let organizationId: string;
  let projectId: string;

  function makeService(dependencies?: TaskDependenciesService) {
    const tasks = new TasksService(prisma, {} as never, {} as never);
    return new AiPlanningService(
      prisma,
      { get: () => 'mock' } as unknown as ConfigService,
      tasks,
      dependencies ?? new TaskDependenciesService(prisma, tasks),
    );
  }

  async function createUser(name: string) {
    const user = await prisma.user.create({
      data: {
        name,
        email: `ai-planner-${randomUUID()}@example.test`,
        passwordHash: 'integration-test-only',
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function createDraft(ownerId = userId) {
    return service.create(ownerId, {
      organizationId,
      projectId,
      requirements: 'Integration test plan',
      document: JSON.stringify(document),
    });
  }

  beforeAll(async () => {
    const urlText = process.env.DATABASE_URL;
    if (!urlText) throw new Error('DATABASE_URL must be set for this test.');
    const url = new URL(urlText);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '5433' ||
      url.pathname !== '/taskforge_ai_planning_test'
    ) {
      throw new Error(
        'Safety check failed: test must target localhost:5433/taskforge_ai_planning_test.',
      );
    }
    prisma = new PrismaService();
    await prisma.$connect();
    memberManagement = new MemberManagementService(prisma);
  });

  beforeEach(async () => {
    const user = await createUser('AI Planner Admin');
    userId = user.id;
    const organization = await prisma.organization.create({
      data: {
        name: 'AI Planner Integration',
        slug: `ai-planner-${randomUUID()}`,
        members: { create: { userId, role: Role.ADMIN } },
      },
    });
    organizationId = organization.id;
    organizationIds.push(organizationId);
    const project = await prisma.project.create({
      data: {
        organizationId,
        name: 'AI Planner Project',
        createdById: userId,
      },
    });
    projectId = project.id;
    service = makeService();
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      for (const id of organizationIds) {
        await prisma.taskDependency.deleteMany({ where: { organizationId: id } });
        await prisma.taskActivity.deleteMany({ where: { organizationId: id } });
        await prisma.task.deleteMany({ where: { organizationId: id, parentId: { not: null } } });
        await prisma.task.deleteMany({ where: { organizationId: id } });
        await prisma.outboxEvent.deleteMany({
          where: { payload: { path: ['organizationId'], equals: id } },
        });
        await prisma.organizationMember.deleteMany({
          where: { organizationId: id },
        });
        await prisma.organization.deleteMany({ where: { id } });
      }
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('serializes repeated concurrent approval and preserves all task side effects once', async () => {
    const draft = await createDraft();
    const input = {
      organizationId,
      draftId: draft.id,
      expectedVersion: 1,
      idempotencyKey: `approval-${randomUUID()}`,
    };
    const results = await Promise.all([
      service.approve(userId, input),
      service.approve(userId, input),
    ]);
    expect(results.filter(({ alreadyApproved }) => alreadyApproved)).toHaveLength(1);
    expect(await prisma.task.count({ where: { organizationId, projectId } })).toBe(3);
    expect(await prisma.taskChecklistItem.count({ where: { organizationId } })).toBe(1);
    expect(await prisma.taskDependency.count({ where: { organizationId, projectId } })).toBe(1);
    expect(await prisma.taskActivity.count({ where: { organizationId } })).toBe(5);
    expect(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['organizationId'], equals: organizationId } },
      }),
    ).toBe(3);
  });

  it('allows only one draft to reserve an organization idempotency key', async () => {
    const [first, second] = await Promise.all([createDraft(), createDraft()]);
    const key = `shared-${randomUUID()}`;
    const results = await Promise.allSettled([
      service.approve(userId, {
        organizationId,
        draftId: first.id,
        expectedVersion: 1,
        idempotencyKey: key,
      }),
      service.approve(userId, {
        organizationId,
        draftId: second.id,
        expectedVersion: 1,
        idempotencyKey: key,
      }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    expect(await prisma.task.count({ where: { organizationId, projectId } })).toBe(3);
  });

  it('holds role, project-membership and project-status authorization stable until approval commits', async () => {
    const manager = await createUser('Concurrent AI Planner Manager');
    await prisma.organizationMember.create({
      data: { organizationId, userId: manager.id, role: Role.MANAGER },
    });
    await prisma.projectMember.create({
      data: { organizationId, projectId, userId: manager.id },
    });
    const draft = await service.create(manager.id, {
      organizationId,
      projectId,
      requirements: 'Concurrent authorization plan',
      document: JSON.stringify(document),
    });

    const realTasks = new TasksService(prisma, {} as never, {} as never);
    let releaseFirstTask!: () => void;
    let firstTaskEntered!: () => void;
    const release = new Promise<void>((resolve) => { releaseFirstTask = resolve; });
    const entered = new Promise<void>((resolve) => { firstTaskEntered = resolve; });
    let delayed = false;
    const delayedTasks = {
      createAuthorizedInTransaction: async (...args: Parameters<TasksService['createAuthorizedInTransaction']>) => {
        if (!delayed) {
          delayed = true;
          firstTaskEntered();
          await release;
        }
        return realTasks.createAuthorizedInTransaction(...args);
      },
      createChecklistItemsInTransaction: (
        ...args: Parameters<TasksService['createChecklistItemsInTransaction']>
      ) => realTasks.createChecklistItemsInTransaction(...args),
    } as TasksService;
    const approvingService = new AiPlanningService(
      prisma,
      { get: () => 'mock' } as unknown as ConfigService,
      delayedTasks,
      new TaskDependenciesService(prisma, realTasks),
    );
    const approval = approvingService.approve(manager.id, {
      organizationId,
      draftId: draft.id,
      expectedVersion: 1,
      idempotencyKey: `authorization-${randomUUID()}`,
    });
    await entered;

    const roleChange = prisma.organizationMember.update({
      where: { userId_organizationId: { userId: manager.id, organizationId } },
      data: { role: Role.EMPLOYEE },
    });
    const projectMemberRemoval = prisma.projectMember.delete({
      where: { projectId_userId: { projectId, userId: manager.id } },
    });
    const archive = prisma.project.update({
      where: { id_organizationId: { id: projectId, organizationId } },
      data: { status: 'ARCHIVED' },
    });
    const remainedPending = await Promise.all(
      [roleChange, projectMemberRemoval, archive].map((mutation) =>
        Promise.race([
          mutation.then(() => false),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 50)),
        ]),
      ),
    );
    expect(remainedPending).toEqual([true, true, true]);

    releaseFirstTask();
    await expect(approval).resolves.toEqual(expect.objectContaining({ alreadyApproved: false }));
    await Promise.all([roleChange, projectMemberRemoval, archive]);
  });

  it('enforces tenant scope for retrieval and bounded project listing', async () => {
    const draft = await createDraft();
    const other = await createUser('Other Tenant Admin');
    const otherOrganization = await prisma.organization.create({
      data: {
        name: 'Other AI Planner Tenant',
        slug: `other-ai-planner-${randomUUID()}`,
        members: { create: { userId: other.id, role: Role.ADMIN } },
      },
    });
    organizationIds.push(otherOrganization.id);

    await expect(
      service.get(userId, otherOrganization.id, draft.id),
    ).rejects.toThrow('Planning draft not found');
    const listed = await service.list(userId, { organizationId, projectId, first: 1 });
    expect(listed.map(({ id }) => id)).toEqual([draft.id]);
  });

  it('rolls back tasks, subtasks, checklists, activities and outbox on dependency failure', async () => {
    const draft = await createDraft();
    const failingService = makeService({
      addAuthorizedInTransaction: async () => {
        throw new Error('controlled dependency failure');
      },
    } as unknown as TaskDependenciesService);

    await expect(failingService.approve(userId, {
      organizationId,
      draftId: draft.id,
      expectedVersion: 1,
      idempotencyKey: `rollback-${randomUUID()}`,
    })).rejects.toThrow('controlled dependency failure');

    expect(await prisma.task.count({ where: { organizationId, projectId } })).toBe(0);
    expect(await prisma.taskChecklistItem.count({ where: { organizationId } })).toBe(0);
    expect(await prisma.taskActivity.count({ where: { organizationId } })).toBe(0);
    expect(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['organizationId'], equals: organizationId } },
      }),
    ).toBe(0);
    expect(
      await prisma.aiPlanningDraft.findUniqueOrThrow({ where: { id: draft.id } }),
    ).toEqual(expect.objectContaining({
      status: 'DRAFT',
      approvalIdempotencyKey: null,
      approvedTaskIds: null,
    }));
  });

  it('does not let AI history block existing organization member removal', async () => {
    const author = await createUser('AI Draft Author');
    await prisma.organizationMember.create({
      data: { organizationId, userId: author.id, role: Role.MANAGER },
    });
    await prisma.projectMember.create({
      data: { organizationId, projectId, userId: author.id },
    });
    await createDraft(author.id);

    await expect(
      memberManagement.removeMember(userId, organizationId, author.id),
    ).resolves.toBe(true);
    expect(await prisma.aiPlanningDraft.count({
      where: { organizationId, createdById: author.id },
    })).toBe(1);
  });
});
