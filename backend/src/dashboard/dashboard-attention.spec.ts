import { describe, expect, it, vi } from 'vitest';
import { Role, TaskPriority, TaskStatus } from '@prisma/client';
import { DashboardService } from './dashboard.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

function setup(role: Role | null) {
  const prisma = {
    organizationMember: {
      findFirst: vi.fn().mockResolvedValue(
        role ? { id: 'member-1', role } : null,
      ),
    },
    project: {
      count: vi.fn().mockResolvedValue(2),
    },
    task: {
      groupBy: vi.fn().mockResolvedValue([
        { status: TaskStatus.TODO, _count: { _all: 4 } },
        { status: TaskStatus.IN_REVIEW, _count: { _all: 2 } },
      ]),
      count: vi.fn()
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(3)
        .mockResolvedValueOnce(2),
    },
  };

  return {
    prisma,
    service: new DashboardService(
      prisma as unknown as PrismaService,
    ),
  };
}

describe('Dashboard attention metrics', () => {
  it.each([Role.ADMIN, Role.MANAGER, Role.EMPLOYEE])(
    'returns correct counts with permission filters for %s',
    async (role) => {
      const { service, prisma } = setup(role);
      const result = await service.getSummary('user-1', 'org-1');

      expect(result.inReviewTasks).toBe(2);
      expect(result.overdueTasks).toBe(1);
      expect(result.highPriorityPendingTasks).toBe(3);
      expect(result.upcomingDeadlineTasks).toBe(2);

      const scope = {
        organizationId: 'org-1',
        deletedAt: null,
        parentId: null,
        ...(role === Role.ADMIN ? {} : {
          project: {
            members: {
              some: {
                userId: 'user-1',
                organizationId: 'org-1',
              },
            },
          },
        }),
      };

      expect(prisma.task.count).toHaveBeenNthCalledWith(2, {
        where: {
          ...scope,
          status: TaskStatus.TODO,
          priority: {
            in: [TaskPriority.HIGH, TaskPriority.URGENT],
          },
        },
      });

      expect(prisma.task.count).toHaveBeenNthCalledWith(3, {
        where: {
          ...scope,
          status: { not: TaskStatus.DONE },
          dueDate: {
            gte: expect.any(Date),
            lte: expect.any(Date),
          },
        },
      });

      const range = prisma.task.count.mock.calls[2][0].where.dueDate;
      expect(range.lte.getTime() - range.gte.getTime())
        .toBe(7 * 24 * 60 * 60 * 1000);
    },
  );

  it('denies access before querying any attention metrics', async () => {
    const { service, prisma } = setup(null);

    await expect(service.getSummary('user-1', 'org-1'))
      .rejects.toThrow('You are not a member of this organization');

    expect(prisma.task.count).not.toHaveBeenCalled();
    expect(prisma.task.groupBy).not.toHaveBeenCalled();
    expect(prisma.project.count).not.toHaveBeenCalled();
  });
});
