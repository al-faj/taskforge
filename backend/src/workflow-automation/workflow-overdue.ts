import {
  WorkflowExecutionOutcome,
} from '@prisma/client';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  findWorkflowManagers,
  hasExecutedWorkflow,
  notifyWorkflowRecipient,
  recordWorkflowOutcome,
  type WorkflowExecutionContext,
} from './workflow-engine.js';

interface OverdueCandidate {
  id: string;
  organizationId: string;
  projectId: string;
  dueDate: Date;
  ruleId: string;
  revision: string;
}

const options = {
  maxWait: 3000,
  timeout: 10000,
};

export async function findOverdueWorkflowCandidates(
  prisma: PrismaService,
  after = '',
): Promise<OverdueCandidate[]> {
  return prisma.$transaction(tx =>
    tx.$queryRaw<OverdueCandidate[]>`
      SELECT
        t."id",
        t."organizationId",
        t."projectId",
        t."dueDate",
        r."id" AS "ruleId",
        r."revision"
      FROM "Task" t
      JOIN "Project" p
        ON p."id" = t."projectId"
        AND p."organizationId" = t."organizationId"
      JOIN "WorkflowRule" r
        ON r."projectId" = t."projectId"
        AND r."organizationId" = t."organizationId"
      WHERE t."deletedAt" IS NULL
        AND t."status" <> 'DONE'
        AND p."status" = 'ACTIVE'
        AND r."enabled" = true
        AND r."trigger" = 'TASK_OVERDUE'
        AND t."dueDate" IS NOT NULL
        AND t."dueDate" <= timezone('UTC', CURRENT_TIMESTAMP)
        AND t."dueDate" >= r."effectiveAt"
        AND t."id" > ${after}
        AND NOT EXISTS (
          SELECT 1
          FROM "WorkflowExecution" e
          WHERE e."ruleId" = r."id"
            AND e."taskId" = t."id"
            AND e."organizationId" = t."organizationId"
            AND e."projectId" = t."projectId"
            AND e."eventKey" = (
              'overdue-' ||
              (
                EXTRACT(EPOCH FROM t."dueDate") * 1000
              )::bigint::text
            )
        )
      ORDER BY t."id"
      LIMIT 20
    `,
    options,
  );
}

export async function executeOverdueWorkflow(
  prisma: PrismaService,
  candidate: OverdueCandidate,
): Promise<void> {
  const {
    organizationId,
    projectId,
  } = candidate;

  await prisma.$transaction(async tx => {
    const projects = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"
      FROM "Project"
      WHERE "id" = ${projectId}
        AND "organizationId" = ${organizationId}
        AND "status" = 'ACTIVE'
      FOR UPDATE
    `;

    if (projects.length !== 1) return;

    const tasks = await tx.$queryRaw<{
      id: string;
      title: string;
      dueDate: Date;
    }[]>`
      SELECT "id", "title", "dueDate"
      FROM "Task"
      WHERE "id" = ${candidate.id}
        AND "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "deletedAt" IS NULL
        AND "status" <> 'DONE'
        AND "dueDate" = ${candidate.dueDate}
        AND "dueDate" <= timezone('UTC', CURRENT_TIMESTAMP)
      FOR UPDATE
    `;

    const task = tasks[0];

    if (!task) return;

    const rule = await tx.workflowRule.findFirst({
      where: {
        id: candidate.ruleId,
        revision: candidate.revision,
        organizationId,
        projectId,
        enabled: true,
        trigger: 'TASK_OVERDUE',
        effectiveAt: { lte: task.dueDate },
      },
    });

    if (!rule) return;

    const context: WorkflowExecutionContext = {
      organizationId,
      projectId,
      taskId: task.id,
      eventKey: `overdue-${task.dueDate.getTime()}`,
    };

    if (await hasExecutedWorkflow(
      tx, rule, context,
    )) {
      return;
    }

    const recipients = await findWorkflowManagers(
      tx, organizationId, projectId,
    );

    if (
      recipients.length === 0 ||
      recipients.length > 100
    ) {
      await recordWorkflowOutcome(
        tx,
        rule,
        context,
        null,
        WorkflowExecutionOutcome.SKIPPED,
        recipients.length === 0
          ? 'NO_ELIGIBLE_RECIPIENT'
          : 'RECIPIENT_LIMIT_EXCEEDED',
      );

      return;
    }

    for (const recipientId of recipients) {
      await notifyWorkflowRecipient(
        tx,
        rule,
        context,
        recipientId,
        `Workflow: Task "${task.title}" is overdue.`,
      );
    }
  }, options);
}
