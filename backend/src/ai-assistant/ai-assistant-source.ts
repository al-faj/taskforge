import type { Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import { assertAiAssistantAccess } from './ai-assistant-access.js';

export async function readAssistantTaskPage(
  prisma: PrismaService,
  userId: string,
  organizationId: string,
  projectId: string,
  after?: string,
  pageSize = 50,
) {
  return prisma.$transaction(
    tx => readAssistantTaskPageInTransaction(
      tx, userId, organizationId, projectId, after, pageSize,
    ),
    {
      isolationLevel: 'RepeatableRead',
      maxWait: 3_000,
      timeout: 10_000,
    },
  );
}

export async function readAssistantTaskPageInTransaction(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  projectId: string,
  after?: string,
  pageSize = 50,
  taskIds?: string[],
) {
  if (taskIds && taskIds.length > 100) {
    throw new BadRequestException('Too many task identifiers');
  }

  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  ) {
    throw new BadRequestException('Invalid page size');
  }

    const role = await assertAiAssistantAccess(
      tx,
      userId,
      organizationId,
      projectId,
    );

    const rows = await tx.task.findMany({
      where: {
        organizationId,
        projectId,
        deletedAt: null,
        ...(taskIds
          ? { id: { in: taskIds } }
          : after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: pageSize + 1,
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        parentId: true,
        dueDate: true,
        updatedAt: true,

        checklistItems: {
          where: { organizationId },
          orderBy: [
            { position: 'asc' },
            { id: 'asc' },
          ],
          take: 51,
          select: {
            content: true,
            completed: true,
          },
        },

        dependencies: {
          where: {
            organizationId,
            projectId,
            blockingTask: { deletedAt: null },
          },
          orderBy: { blockingTaskId: 'asc' },
          take: 51,
          select: {
            blockingTaskId: true,
            blockingTask: {
              select: {
                title: true,
                status: true,
              },
            },
          },
        },
      },
    });

    const hasMore = rows.length > pageSize;

    const items = rows.slice(0, pageSize).map((row) => ({
      ...row,
      checklistItems: row.checklistItems.slice(0, 50),
      dependencies: row.dependencies.slice(0, 50),
      checklistTruncated: row.checklistItems.length > 50,
      dependenciesTruncated: row.dependencies.length > 50,
    }));

    return {
      role,
      items,
      hasMore,
      nextCursor: hasMore
        ? items[items.length - 1]!.id
        : null,
    };
}
