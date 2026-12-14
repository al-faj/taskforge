import type { Prisma } from '@prisma/client';

import {
  assertAiAssistantAccess,
} from './ai-assistant-access.js';

import {
  assertAssistantProjectConsent,
} from './ai-assistant-policy.js';

export interface AssistantProjectMetrics {
  total: number;
  todo: number;
  inProgress: number;
  inReview: number;
  completed: number;
  overdue: number;
  blocked: number;
  completionPercentage: number;
}

export async function readAssistantProjectMetrics(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  projectId: string,
): Promise<AssistantProjectMetrics> {
  await assertAiAssistantAccess(
    tx, userId, organizationId, projectId,
  );

  await assertAssistantProjectConsent(
    tx, organizationId, projectId,
  );

  const rows = await tx.$queryRaw<
    Omit<AssistantProjectMetrics, 'completionPercentage'>[]
  >`
    SELECT
      COUNT(*)::int AS "total",

      COUNT(*) FILTER (
        WHERE t."status" = 'TODO'
      )::int AS "todo",

      COUNT(*) FILTER (
        WHERE t."status" = 'IN_PROGRESS'
      )::int AS "inProgress",

      COUNT(*) FILTER (
        WHERE t."status" = 'IN_REVIEW'
      )::int AS "inReview",

      COUNT(*) FILTER (
        WHERE t."status" = 'DONE'
      )::int AS "completed",

      COUNT(*) FILTER (
        WHERE t."status" <> 'DONE'
          AND t."dueDate" <
            timezone('UTC', CURRENT_TIMESTAMP)
      )::int AS "overdue",

      COUNT(*) FILTER (
        WHERE t."status" <> 'DONE'
          AND EXISTS (
            SELECT 1
            FROM "TaskDependency" d
            JOIN "Task" b
              ON b."id" = d."blockingTaskId"
              AND b."organizationId" = d."organizationId"
              AND b."projectId" = d."projectId"
            WHERE d."taskId" = t."id"
              AND d."organizationId" = t."organizationId"
              AND d."projectId" = t."projectId"
              AND b."deletedAt" IS NULL
              AND b."status" <> 'DONE'
          )
      )::int AS "blocked"

    FROM "Task" t
    WHERE t."organizationId" = ${organizationId}
      AND t."projectId" = ${projectId}
      AND t."deletedAt" IS NULL
  `;

  const result = rows[0]!;

  return {
    ...result,

    completionPercentage: result.total === 0
      ? 0
      : Math.round(
          result.completed / result.total * 100,
        ),
  };
}
