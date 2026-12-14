import {
  NotificationType,
  TaskStatus,
  TaskPriority,
  WorkflowTrigger,
  WorkflowExecutionOutcome,
  type Prisma,
  type WorkflowRule,
} from '@prisma/client';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  parseWorkflowEvent,
  resolveWorkflowTriggers,
  workflowDedupeKey,
} from './workflow-event.js';

export interface WorkflowExecutionContext {
  organizationId: string;
  projectId: string;
  taskId: string;
  eventKey: string;
}

export async function hasExecutedWorkflow(
  tx: Prisma.TransactionClient,
  rule: WorkflowRule,
  context: WorkflowExecutionContext,
): Promise<boolean> {
  const existing = await tx.workflowExecution.findFirst({
    where: {
      organizationId: context.organizationId,
      projectId: context.projectId,
      taskId: context.taskId,
      ruleId: rule.id,
      eventKey: context.eventKey,
    },
    select: { id: true },
  });

  return existing !== null;
}

export async function recordWorkflowOutcome(
  tx: Prisma.TransactionClient,
  rule: WorkflowRule,
  context: WorkflowExecutionContext,
  recipientId: string | null,
  outcome: WorkflowExecutionOutcome,
  reason: string | null = null,
) {
  await tx.workflowExecution.create({
    data: {
      ...context,
      ruleId: rule.id,
      ruleRevision: rule.revision,
      trigger: rule.trigger,
      recipientId,
      outcome,
      reason,
      dedupeKey: workflowDedupeKey(
        rule.id,
        context.eventKey,
        context.taskId,
        recipientId,
      ),
    },
  });
}

export async function notifyWorkflowRecipient(
  tx: Prisma.TransactionClient,
  rule: WorkflowRule,
  context: WorkflowExecutionContext,
  recipientId: string,
  message: string,
  alreadyNotified = false,
) {
  await recordWorkflowOutcome(
    tx,
    rule,
    context,
    recipientId,
    alreadyNotified
      ? WorkflowExecutionOutcome.REUSED_NOTIFICATION
      : WorkflowExecutionOutcome.NOTIFIED,
  );

  if (!alreadyNotified) {
    await tx.notification.create({
      data: {
        organizationId: context.organizationId,
        taskId: context.taskId,
        recipientId,
        type: NotificationType.WORKFLOW_AUTOMATION,
        message,
      },
    });
  }
}

export async function findWorkflowManagers(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ userId: string }[]>`
    SELECT pm."userId"
    FROM "ProjectMember" pm
    JOIN "OrganizationMember" om
      ON om."userId" = pm."userId"
      AND om."organizationId" = pm."organizationId"
    WHERE pm."organizationId" = ${organizationId}
      AND pm."projectId" = ${projectId}
      AND om."role" = 'MANAGER'
    ORDER BY pm."userId"
    LIMIT 101
    FOR SHARE OF pm, om
  `;

  return rows.map(row => row.userId);
}

export async function isWorkflowProjectMember(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT pm."id"
    FROM "ProjectMember" pm
    JOIN "OrganizationMember" om
      ON om."userId" = pm."userId"
      AND om."organizationId" = pm."organizationId"
    WHERE pm."organizationId" = ${organizationId}
      AND pm."projectId" = ${projectId}
      AND pm."userId" = ${userId}
    FOR SHARE OF pm, om
  `;

  return rows.length === 1;
}

export async function processWorkflowTaskEvent(
  prisma: PrismaService,
  input: unknown,
): Promise<void> {
  const event = parseWorkflowEvent(input);

  if (!event) return;

  const { organizationId, taskId } = event;
  const { projectId } = event.workflow;

  const occurredAt = new Date(event.occurredAt);

  if (occurredAt.getTime() > Date.now() + 60_000) {
    return;
  }

  const triggers = resolveWorkflowTriggers(event);

  if (!triggers.length) return;

  await prisma.$transaction(async tx => {
    // Serialize rule changes and automation execution within
    // this project, including concurrent queue deliveries.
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
      priority: TaskPriority;
      status: TaskStatus;
      assigneeId: string | null;
    }[]>`
      SELECT
        "id", "title", "priority",
        "status", "assigneeId"
      FROM "Task"
      WHERE "id" = ${taskId}
        AND "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "deletedAt" IS NULL
      FOR UPDATE
    `;

    const task = tasks[0];

    if (!task) return;

    const rules = await tx.workflowRule.findMany({
      where: {
        organizationId,
        projectId,
        enabled: true,
        trigger: { in: triggers },
        effectiveAt: { lte: occurredAt },
      },
      orderBy: { trigger: 'asc' },
      take: 3,
    });

    const context: WorkflowExecutionContext = {
      organizationId,
      projectId,
      taskId,
      eventKey: event.eventId,
    };

    for (const rule of rules) {
      if (rule.trigger === WorkflowTrigger.DEPENDENCY_UNBLOCKED) {
        if (task.status === TaskStatus.DONE) {
          await processUnblockedDependents(
            tx, rule, context, occurredAt,
          );
        }

        continue;
      }

      if (await hasExecutedWorkflow(tx, rule, context)) {
        continue;
      }

      const skip = (reason: string) =>
        recordWorkflowOutcome(
          tx,
          rule,
          context,
          null,
          WorkflowExecutionOutcome.SKIPPED,
          reason,
        );

      let recipients: string[];
      let message: string;

      switch (rule.trigger) {
        case WorkflowTrigger.TASK_ASSIGNED: {
          if (
            !task.assigneeId ||
            task.assigneeId !== event.workflow.assigneeId ||
            task.status === TaskStatus.DONE
          ) {
            await skip('STALE_ASSIGNMENT');
            continue;
          }

          if (!await isWorkflowProjectMember(
            tx,
            organizationId,
            projectId,
            task.assigneeId,
          )) {
            await skip('RECIPIENT_NOT_AUTHORIZED');
            continue;
          }

          recipients = [task.assigneeId];

          message = `Workflow: You have been assigned to task "${task.title}".`;

          break;
        }

        case WorkflowTrigger.HIGH_PRIORITY_TASK_CREATED: {
          if (
            task.status === TaskStatus.DONE ||
            (
              task.priority !== TaskPriority.HIGH &&
              task.priority !== TaskPriority.URGENT
            )
          ) {
            await skip('STALE_PRIORITY');
            continue;
          }

          recipients = await findWorkflowManagers(
            tx, organizationId, projectId,
          );

          message = `Workflow: High-priority task "${task.title}" requires attention.`;

          break;
        }

        case WorkflowTrigger.TASK_ENTERED_REVIEW: {
          if (task.status !== TaskStatus.IN_REVIEW) {
            await skip('STALE_REVIEW');
            continue;
          }

          recipients = await findWorkflowManagers(
            tx, organizationId, projectId,
          );

          message = `Workflow: Task "${task.title}" is ready for review.`;

          break;
        }

        default:
          continue;
      }

      if (recipients.length === 0) {
        await skip('NO_ELIGIBLE_RECIPIENT');
        continue;
      }

      if (recipients.length > 100) {
        await skip('RECIPIENT_LIMIT_EXCEEDED');
        continue;
      }

      for (const recipientId of recipients) {
        await notifyWorkflowRecipient(
          tx,
          rule,
          context,
          recipientId,
          message,
          event.workflow.alreadyNotified.includes(recipientId),
        );
      }
    }
  }, {
    maxWait: 3000,
    timeout: 10000,
  });
}


async function processUnblockedDependents(
  tx: Prisma.TransactionClient,
  rule: WorkflowRule,
  context: WorkflowExecutionContext,
  occurredAt: Date,
): Promise<void> {
  const { organizationId, projectId, taskId } = context;

  const dependents = await tx.$queryRaw<{
    id: string;
    title: string;
    assigneeId: string | null;
  }[]>`
    SELECT t."id", t."title", t."assigneeId"
    FROM "TaskDependency" d
    JOIN "Task" t
      ON t."id" = d."taskId"
      AND t."organizationId" = d."organizationId"
      AND t."projectId" = d."projectId"
    WHERE d."organizationId" = ${organizationId}
      AND d."projectId" = ${projectId}
      AND d."blockingTaskId" = ${taskId}
      AND d."createdAt" <= ${occurredAt}
      AND t."deletedAt" IS NULL
      AND t."status" <> 'DONE'
    ORDER BY t."id"
    LIMIT 101
    FOR UPDATE OF t
  `;

  if (dependents.length > 100) {
    if (!await hasExecutedWorkflow(tx, rule, context)) {
      await recordWorkflowOutcome(
        tx, rule, context, null,
        WorkflowExecutionOutcome.SKIPPED,
        'DEPENDENT_LIMIT_EXCEEDED',
      );
    }

    return;
  }

  for (const dependent of dependents) {
    const blockers = await tx.$queryRaw<{
      id: string;
      status: TaskStatus;
      createdAt: Date;
    }[]>`
      SELECT b."id", b."status", d."createdAt"
      FROM "TaskDependency" d
      JOIN "Task" b
        ON b."id" = d."blockingTaskId"
        AND b."organizationId" = d."organizationId"
        AND b."projectId" = d."projectId"
      WHERE d."organizationId" = ${organizationId}
        AND d."projectId" = ${projectId}
        AND d."taskId" = ${dependent.id}
        AND b."deletedAt" IS NULL
      ORDER BY b."id"
      LIMIT 101
      FOR SHARE OF b, d
    `;

    if (
      !blockers.some(blocker =>
        blocker.id === taskId &&
        blocker.createdAt <= occurredAt,
      ) ||
      blockers.some(blocker =>
        blocker.status !== TaskStatus.DONE,
      ) ||
      blockers.length > 100
    ) {
      continue;
    }

    // Multiple blocker completion events share one execution
    // identity for this dependent and rule activation.
    const dependentContext: WorkflowExecutionContext = {
      organizationId,
      projectId,
      taskId: dependent.id,
      eventKey: `unblocked-${rule.revision}`,
    };

    if (await hasExecutedWorkflow(
      tx, rule, dependentContext,
    )) {
      continue;
    }

    const recipientId = dependent.assigneeId;

    if (
      !recipientId ||
      !await isWorkflowProjectMember(
        tx, organizationId, projectId, recipientId,
      )
    ) {
      await recordWorkflowOutcome(
        tx, rule, dependentContext, null,
        WorkflowExecutionOutcome.SKIPPED,
        'NO_ELIGIBLE_RECIPIENT',
      );

      continue;
    }

    await notifyWorkflowRecipient(
      tx,
      rule,
      dependentContext,
      recipientId,
      `Workflow: All active blockers for task "${dependent.title}" are complete.`,
    );
  }
}
