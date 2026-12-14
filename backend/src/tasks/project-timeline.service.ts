import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProjectStatus, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  calculateProjectProgress,
  calculateTaskProgress,
} from '../dashboard/progress.js';
import type { ProjectTimeline } from './entities/project-timeline.entity.js';

export const TIMELINE_MAX_TASKS = 2000;
export const TIMELINE_MAX_DEPENDENCIES = 10000;
export const TIMELINE_MAX_CHECKLIST_ITEMS = 50000;

@Injectable()
export class ProjectTimelineService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    userId: string,
    organizationId: string,
    projectId: string,
  ): Promise<ProjectTimeline> {
    return this.prisma.$transaction(async (tx) => {
      const membership = await tx.organizationMember.findUnique({
        where: {
          userId_organizationId: { userId, organizationId },
        },
        select: { role: true },
      });

      if (!membership) {
        throw new ForbiddenException(
          'You are not a member of this organization',
        );
      }

      const project = await tx.project.findUnique({
        where: {
          id_organizationId: { id: projectId, organizationId },
        },
        select: { id: true, status: true },
      });

      if (!project) {
        throw new NotFoundException('Project not found');
      }

      if (membership.role !== Role.ADMIN) {
        const projectMember = await tx.projectMember.findFirst({
          where: { projectId, organizationId, userId },
          select: { id: true },
        });

        if (!projectMember) {
          throw new ForbiddenException(
            'You must be a project member to view project tasks',
          );
        }
      }

      const checklistCount = await tx.taskChecklistItem.count({
        where: {
          organizationId,
          task: {
            organizationId,
            projectId,
            deletedAt: null,
          },
        },
        take: TIMELINE_MAX_CHECKLIST_ITEMS + 1,
      });

      if (checklistCount > TIMELINE_MAX_CHECKLIST_ITEMS) {
        throw new BadRequestException(
          'Project timeline exceeds supported size',
        );
      }

      const [tasks, dependencies] = await Promise.all([
        tx.task.findMany({
          take: TIMELINE_MAX_TASKS + 1,
          where: { organizationId, projectId, deletedAt: null },
          select: {
            id: true,
            parentId: true,
            title: true,
            status: true,
            priority: true,
            assigneeId: true,
            startDate: true,
            dueDate: true,
            checklistItems: {
              select: { completed: true },
            },
          },
          orderBy: [
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
        }),
        tx.taskDependency.findMany({
          take: TIMELINE_MAX_DEPENDENCIES + 1,
          where: {
            organizationId,
            projectId,
            task: { deletedAt: null },
            blockingTask: { deletedAt: null },
          },
          select: {
            taskId: true,
            blockingTaskId: true,
          },
          orderBy: [
            { taskId: 'asc' },
            { blockingTaskId: 'asc' },
          ],
        }),
      ]);

      if (
        tasks.length > TIMELINE_MAX_TASKS ||
        dependencies.length > TIMELINE_MAX_DEPENDENCIES
      ) {
        throw new BadRequestException(
          'Project timeline exceeds supported size',
        );
      }

      const children = new Map<string, typeof tasks>();
      const visibleIds = new Set(tasks.map((task) => task.id));

      for (const task of tasks) {
        if (task.parentId) {
          const group = children.get(task.parentId) ?? [];
          group.push(task);
          children.set(task.parentId, group);
        }
      }

      const archived = project.status === ProjectStatus.ARCHIVED;

      return {
        projectId: project.id,
        archived,
        canEditSchedule:
          !archived &&
          (membership.role === Role.ADMIN ||
            membership.role === Role.MANAGER),
        progress: calculateProjectProgress(tasks).percent,
        tasks: tasks.map((task) => ({
          id: task.id,
          parentId: task.parentId,
          title: task.title,
          status: task.status,
          priority: task.priority,
          assigneeId: task.assigneeId,
          startDate: task.startDate,
          dueDate: task.dueDate,
          progress: calculateTaskProgress(
            task,
            task.parentId ? [] : children.get(task.id) ?? [],
          ).percent,
        })),
        dependencies: dependencies.filter(
          (edge) =>
            visibleIds.has(edge.taskId) &&
            visibleIds.has(edge.blockingTaskId),
        ),
      };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }
}
