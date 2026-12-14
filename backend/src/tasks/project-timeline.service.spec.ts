import { describe, it, expect, vi } from 'vitest';
import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ProjectStatus,
  Role,
  TaskPriority,
  TaskStatus,
} from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  ProjectTimelineService,
  TIMELINE_MAX_TASKS,
  TIMELINE_MAX_DEPENDENCIES,
  TIMELINE_MAX_CHECKLIST_ITEMS,
} from './project-timeline.service.js';

const USER = 'user-1';
const ORG = 'org-1';
const PROJECT = 'project-1';

function setup(role: Role | null = Role.ADMIN) {
  const tx = {
    organizationMember: {
      findUnique: vi.fn().mockResolvedValue(
        role ? { role } : null,
      ),
    },
    project: {
      findUnique: vi.fn().mockResolvedValue({
        id: PROJECT,
        status: ProjectStatus.ACTIVE,
      }),
    },
    projectMember: {
      findFirst: vi.fn().mockResolvedValue({ id: 'member-1' }),
    },
    task: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    taskChecklistItem: {
      count: vi.fn().mockResolvedValue(0),
    },
    taskDependency: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (callback) => callback(tx)),
  };

  const service = new ProjectTimelineService(
    prisma as unknown as PrismaService,
  );

  return { service, tx, prisma };
}

function task(overrides = {}) {
  return {
    id: 'task-1',
    parentId: null,
    title: 'Prepare report',
    status: TaskStatus.TODO,
    priority: TaskPriority.MEDIUM,
    assigneeId: null,
    startDate: null,
    dueDate: null,
    checklistItems: [],
    ...overrides,
  };
}

describe('ProjectTimelineService', () => {

  it('bounds checklist records within the authorized project', async () => {
    const { service, tx } = setup();

    await service.get(USER, ORG, PROJECT);

    expect(tx.taskChecklistItem.count).toHaveBeenCalledWith({
      where: {
        organizationId: ORG,
        task: {
          organizationId: ORG,
          projectId: PROJECT,
          deletedAt: null,
        },
      },
      take: TIMELINE_MAX_CHECKLIST_ITEMS + 1,
    });
  });

  it('rejects excessive checklist data before loading tasks', async () => {
    const { service, tx } = setup();

    tx.taskChecklistItem.count.mockResolvedValue(
      TIMELINE_MAX_CHECKLIST_ITEMS + 1,
    );

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(
      'Project timeline exceeds supported size',
    );

    expect(tx.task.findMany).not.toHaveBeenCalled();
    expect(tx.taskDependency.findMany).not.toHaveBeenCalled();
  });

  it('accepts checklist data at the supported limit', async () => {
    const { service, tx } = setup();

    tx.taskChecklistItem.count.mockResolvedValue(
      TIMELINE_MAX_CHECKLIST_ITEMS,
    );

    await expect(
      service.get(USER, ORG, PROJECT),
    ).resolves.toMatchObject({
      projectId: PROJECT,
    });
  });

  it('never counts checklist records for unauthorized users', async () => {
    const { service, tx } = setup(null);

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(ForbiddenException);

    expect(tx.taskChecklistItem.count).not.toHaveBeenCalled();
  });



  it('bounds timeline database queries', async () => {
    const { service, tx } = setup();

    await service.get(USER, ORG, PROJECT);

    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: TIMELINE_MAX_TASKS + 1,
      }),
    );

    expect(tx.taskDependency.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: TIMELINE_MAX_DEPENDENCIES + 1,
      }),
    );
  });

  it('rejects oversized task timelines without truncation', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue(
      Array.from(
        { length: TIMELINE_MAX_TASKS + 1 },
        (_, index) => task({ id: `task-${index}` }),
      ),
    );

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(
      'Project timeline exceeds supported size',
    );
  });

  it('rejects oversized dependency graphs', async () => {
    const { service, tx } = setup();

    tx.taskDependency.findMany.mockResolvedValue(
      Array.from(
        { length: TIMELINE_MAX_DEPENDENCIES + 1 },
        (_, index) => ({
          taskId: `task-${index}`,
          blockingTaskId: 'blocker',
        }),
      ),
    );

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(
      'Project timeline exceeds supported size',
    );
  });

  it('accepts timelines at the supported task limit', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue(
      Array.from(
        { length: TIMELINE_MAX_TASKS },
        (_, index) => task({ id: `task-${index}` }),
      ),
    );

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks).toHaveLength(TIMELINE_MAX_TASKS);
  });


  it('allows organization admins without project membership', async () => {
    const { service, tx } = setup();

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.canEditSchedule).toBe(true);
    expect(tx.projectMember.findFirst).not.toHaveBeenCalled();
  });

  it('allows managers belonging to the project', async () => {
    const { service, tx } = setup(Role.MANAGER);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.canEditSchedule).toBe(true);
    expect(tx.projectMember.findFirst).toHaveBeenCalledWith({
      where: {
        projectId: PROJECT,
        organizationId: ORG,
        userId: USER,
      },
      select: { id: true },
    });
  });

  it('allows employees read-only access', async () => {
    const { service } = setup(Role.EMPLOYEE);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.canEditSchedule).toBe(false);
  });

  it('rejects users outside the organization before reading project data', async () => {
    const { service, tx } = setup(null);

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(ForbiddenException);

    expect(tx.project.findUnique).not.toHaveBeenCalled();
    expect(tx.task.findMany).not.toHaveBeenCalled();
    expect(tx.taskDependency.findMany).not.toHaveBeenCalled();
  });

  it('rejects projects outside the organization scope', async () => {
    const { service, tx } = setup();

    tx.project.findUnique.mockResolvedValue(null);

    await expect(
      service.get(USER, ORG, PROJECT),
    ).rejects.toThrow(NotFoundException);

    expect(tx.project.findUnique).toHaveBeenCalledWith({
      where: {
        id_organizationId: {
          id: PROJECT,
          organizationId: ORG,
        },
      },
      select: { id: true, status: true },
    });

    expect(tx.task.findMany).not.toHaveBeenCalled();
  });

  it.each([Role.MANAGER, Role.EMPLOYEE])(
    'rejects non-project members with role %s',
    async (role) => {
      const { service, tx } = setup(role);

      tx.projectMember.findFirst.mockResolvedValue(null);

      await expect(
        service.get(USER, ORG, PROJECT),
      ).rejects.toThrow(ForbiddenException);

      expect(tx.task.findMany).not.toHaveBeenCalled();
      expect(tx.taskDependency.findMany).not.toHaveBeenCalled();
    },
  );

  it.each([Role.ADMIN, Role.MANAGER, Role.EMPLOYEE])(
    'makes archived projects read-only for %s',
    async (role) => {
      const { service, tx } = setup(role);

      tx.project.findUnique.mockResolvedValue({
        id: PROJECT,
        status: ProjectStatus.ARCHIVED,
      });

      const result = await service.get(USER, ORG, PROJECT);

      expect(result.archived).toBe(true);
      expect(result.canEditSchedule).toBe(false);
    },
  );

  it('scopes tasks and dependencies to live project records', async () => {
    const { service, tx } = setup();

    await service.get(USER, ORG, PROJECT);

    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: ORG,
          projectId: PROJECT,
          deletedAt: null,
        },
      }),
    );

    expect(tx.taskDependency.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: ORG,
          projectId: PROJECT,
          task: { deletedAt: null },
          blockingTask: { deletedAt: null },
        },
      }),
    );
  });

  it('filters dependency edges with invisible endpoints', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue([
      task({ id: 'a' }),
      task({ id: 'b' }),
    ]);

    tx.taskDependency.findMany.mockResolvedValue([
      { taskId: 'a', blockingTaskId: 'b' },
      { taskId: 'a', blockingTaskId: 'deleted' },
      { taskId: 'deleted', blockingTaskId: 'b' },
    ]);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.dependencies).toEqual([
      { taskId: 'a', blockingTaskId: 'b' },
    ]);
  });

  it('reuses checklist and subtask progress consistently', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue([
      task({
        id: 'root',
        checklistItems: [
          { completed: true },
          { completed: false },
        ],
      }),
      task({
        id: 'child',
        parentId: 'root',
        status: TaskStatus.DONE,
      }),
    ]);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks[0].progress).toBe(75);
    expect(result.tasks[1].progress).toBe(100);
    expect(result.progress).toBe(75);
  });

  it('preserves unscheduled tasks without inventing dates', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue([task()]);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks[0].startDate).toBeNull();
    expect(result.tasks[0].dueDate).toBeNull();
    expect(result.tasks[0].progress).toBe(0);
  });

  it('preserves partially scheduled tasks', async () => {
    const { service, tx } = setup();

    const dueDate = new Date('2027-01-15T00:00:00Z');

    tx.task.findMany.mockResolvedValue([
      task({ dueDate }),
    ]);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks[0].startDate).toBeNull();
    expect(result.tasks[0].dueDate).toEqual(dueDate);
  });

  it('returns an empty timeline for an empty project', async () => {
    const { service } = setup();

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks).toEqual([]);
    expect(result.dependencies).toEqual([]);
    expect(result.progress).toBe(0);
  });

  it('uses a consistent repeatable-read transaction', async () => {
    const { service, prisma } = setup();

    await service.get(USER, ORG, PROJECT);

    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.RepeatableRead,
      },
    );
  });

  it('avoids per-task database queries for large projects', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue(
      Array.from({ length: 1000 }, (_, index) =>
        task({ id: `task-${index}` }),
      ),
    );

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks).toHaveLength(1000);
    expect(tx.task.findMany).toHaveBeenCalledTimes(1);
    expect(tx.taskDependency.findMany).toHaveBeenCalledTimes(1);
  });

  it('does not expose internal checklist records', async () => {
    const { service, tx } = setup();

    tx.task.findMany.mockResolvedValue([
      task({ checklistItems: [{ completed: true }] }),
    ]);

    const result = await service.get(USER, ORG, PROJECT);

    expect(result.tasks[0]).not.toHaveProperty('checklistItems');
  });
});
