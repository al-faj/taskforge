import { BadRequestException } from '@nestjs/common';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  assertWorkflowManager,
} from './workflow-access.js';

import type {
  WorkflowScope,
} from './workflow-rules.js';

const PAGE_SIZE = 20;

function parseCursor(after?: string | null) {
  if (after == null) return null;

  if (
    typeof after !== 'string' ||
    after.length !== 61
  ) {
    throw new BadRequestException(
      'Invalid workflow history cursor',
    );
  }

  const [timestamp, id, extra] = after.split('|');

  if (
    !timestamp ||
    !id ||
    extra !== undefined ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw new BadRequestException(
      'Invalid workflow history cursor',
    );
  }

  const createdAt = new Date(timestamp);

  if (
    !Number.isFinite(createdAt.getTime()) ||
    createdAt.toISOString() !== timestamp
  ) {
    throw new BadRequestException(
      'Invalid workflow history cursor',
    );
  }

  return { createdAt, id };
}

export async function listWorkflowExecutions(
  prisma: PrismaService,
  scope: WorkflowScope,
  after?: string | null,
) {
  const cursor = parseCursor(after);

  return prisma.$transaction(async tx => {
    await assertWorkflowManager(
      tx,
      scope.userId,
      scope.organizationId,
      scope.projectId,
    );

    const rows = await tx.workflowExecution.findMany({
      where: {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        ...(cursor ? {
          OR: [
            {
              createdAt: { lt: cursor.createdAt },
            },
            {
              createdAt: cursor.createdAt,
              id: { lt: cursor.id },
            },
          ],
        } : {}),
      },
      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' },
      ],
      take: PAGE_SIZE + 1,
      select: {
        id: true,
        taskId: true,
        ruleId: true,
        trigger: true,
        outcome: true,
        reason: true,
        createdAt: true,
      },
    });

    const hasMore = rows.length > PAGE_SIZE;
    const items = rows.slice(0, PAGE_SIZE);
    const last = items.at(-1);

    return {
      items,
      hasMore,
      nextCursor: hasMore && last
        ? `${last.createdAt.toISOString()}|${last.id}`
        : null,
    };
  }, {
    maxWait: 3000,
    timeout: 10000,
  });
}
