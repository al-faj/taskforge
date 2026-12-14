import { ForbiddenException, Injectable } from '@nestjs/common';
import { Role, TaskPriority, TaskStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { DashboardSummary } from './entities/dashboard-summary.entity.js';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(
    userId: string,
    organizationId: string,
  ): Promise<DashboardSummary> {
    const membership = await this.prisma.organizationMember.findFirst({
      where: {
        userId,
        organizationId,
      },
      select: {
        id: true,
        role: true,
      },
    });

    if (!membership) {
      throw new ForbiddenException(
        'You are not a member of this organization',
      );
    }

    const isAdmin = membership.role === Role.ADMIN;

    const projectMemberFilter = isAdmin
      ? {}
      : {
          members: {
            some: {
              userId,
              organizationId,
            },
          },
        };

    const projectWhere = {
      organizationId,
      ...projectMemberFilter,
    };

    const taskWhere = isAdmin
      ? { organizationId, deletedAt: null, parentId: null }
      : {
          organizationId,
          deletedAt: null,
          parentId: null,
          project: {
            members: {
              some: {
                userId,
                organizationId,
              },
            },
          },
        };

    const now = new Date();
    const upcomingDeadline = new Date(
      now.getTime() + 7 * 24 * 60 * 60 * 1000,
    );

    const [
      totalProjects,
      taskGroups,
      overdueTasks,
      highPriorityPendingTasks,
      upcomingDeadlineTasks,
    ] = await Promise.all([
      this.prisma.project.count({
        where: projectWhere,
      }),

      this.prisma.task.groupBy({
        by: ['status'],
        where: taskWhere,
        _count: {
          _all: true,
        },
      }),

      this.prisma.task.count({
        where: {
          ...taskWhere,
          dueDate: {
            lt: now,
          },
          status: {
            not: TaskStatus.DONE,
          },
        },
      }),

      this.prisma.task.count({
        where: {
          ...taskWhere,
          status: TaskStatus.TODO,
          priority: {
            in: [TaskPriority.HIGH, TaskPriority.URGENT],
          },
        },
      }),

      this.prisma.task.count({
        where: {
          ...taskWhere,
          status: {
            not: TaskStatus.DONE,
          },
          dueDate: {
            gte: now,
            lte: upcomingDeadline,
          },
        },
      }),
    ]);

    const counts = new Map(
      taskGroups.map((group) => [group.status, group._count._all]),
    );

    const totalTasks = taskGroups.reduce(
      (total, group) => total + group._count._all,
      0,
    );

    return {
      totalProjects,
      totalTasks,
      pendingTasks: counts.get(TaskStatus.TODO) ?? 0,
      inProgressTasks: counts.get(TaskStatus.IN_PROGRESS) ?? 0,
      completedTasks: counts.get(TaskStatus.DONE) ?? 0,
      overdueTasks,
      inReviewTasks: counts.get(TaskStatus.IN_REVIEW) ?? 0,
      highPriorityPendingTasks,
      upcomingDeadlineTasks,
    };
  }
}
