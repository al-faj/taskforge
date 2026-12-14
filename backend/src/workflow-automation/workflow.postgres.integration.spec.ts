import {
  findOverdueWorkflowCandidates,
  executeOverdueWorkflow,
} from './workflow-overdue.js';

import { processWorkflowTaskEvent } from './workflow-engine.js';
import { workflowDedupeKey } from './workflow-event.js';
import {
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
} from 'vitest';

import { randomUUID } from 'node:crypto';
import { PrismaClient, Role } from '@prisma/client';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  createWorkflowRule,
  listWorkflowRules,
  setWorkflowRuleEnabled,
  deleteWorkflowRule,
} from './workflow-rules.js';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!url)(
  'Workflow automation foundation',
  () => {
    let prisma: PrismaClient;
    let service: PrismaService;

    beforeAll(async () => {
      const db = new URL(url!);

      if (
        db.protocol !== 'postgresql:' ||
        db.hostname !== '127.0.0.1' ||
        db.username !== 'rag_qa' ||
        db.pathname !== '/taskforge_rag_qa' ||
        !db.port ||
        process.env.DATABASE_URL !== url
      ) {
        throw new Error('Unsafe integration database');
      }

      prisma = new PrismaClient({
        datasourceUrl: url,
      });

      service = prisma as unknown as PrismaService;

      await prisma.$connect();
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    async function fixture() {
      const user = await prisma.user.create({
        data: {
          name: 'Synthetic Workflow User',
          email: `${randomUUID()}@example.invalid`,
          passwordHash: 'synthetic-only',
        },
      });

      const organization = await prisma.organization.create({
        data: {
          name: 'Synthetic Workflow Organization',
          slug: `workflow-${randomUUID()}`,
        },
      });

      await prisma.organizationMember.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          role: Role.ADMIN,
        },
      });

      const project = await prisma.project.create({
        data: {
          organizationId: organization.id,
          createdById: user.id,
          name: 'Synthetic Workflow Project',
        },
      });

      return {
        userId: user.id,
        organizationId: organization.id,
        projectId: project.id,
      };
    }

    const create = (
      scope: Awaited<ReturnType<typeof fixture>>,
    ) => createWorkflowRule(
      service,
      scope,
      'TASK_OVERDUE',
      'NOTIFY_PROJECT_MANAGERS',
    );

    it('creates disabled rules and manages their lifecycle', async () => {
      const scope = await fixture();

      const rule = await create(scope);

      expect(rule.enabled).toBe(false);
      expect(await listWorkflowRules(service, scope))
        .toHaveLength(1);

      const enabled = await setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      );

      expect(enabled.enabled).toBe(true);
      expect(enabled.revision).not.toBe(rule.revision);

      const repeated = await setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      );

      expect(repeated.revision).toBe(enabled.revision);

      const disabled = await setWorkflowRuleEnabled(
        service, scope, rule.id, false,
      );

      expect(disabled.enabled).toBe(false);
      expect(disabled.revision).not.toBe(enabled.revision);

      expect(await deleteWorkflowRule(
        service, scope, rule.id,
      )).toBe(true);

      expect(await listWorkflowRules(service, scope))
        .toHaveLength(0);
    });

    it('isolates workflow rules across tenants', async () => {
      const a = await fixture();
      const b = await fixture();

      const rule = await create(a);

      await expect(listWorkflowRules(service, {
        ...a,
        userId: b.userId,
      })).rejects.toThrow('Workflow access denied');

      await expect(create({
        ...a,
        organizationId: b.organizationId,
      })).rejects.toThrow('Workflow access denied');

      await expect(setWorkflowRuleEnabled(
        service, b, rule.id, true,
      )).rejects.toThrow('Workflow rule not found');

      await expect(deleteWorkflowRule(
        service, b, rule.id,
      )).rejects.toThrow('Workflow rule not found');

      expect((await listWorkflowRules(
        service, a,
      ))[0]?.enabled).toBe(false);
    });

    it('requires project membership for managers', async () => {
      const scope = await fixture();

      await prisma.organizationMember.update({
        where: {
          userId_organizationId: {
            userId: scope.userId,
            organizationId: scope.organizationId,
          },
        },
        data: { role: Role.MANAGER },
      });

      await expect(create(scope))
        .rejects.toThrow('Workflow access denied');

      await prisma.projectMember.create({
        data: {
          userId: scope.userId,
          organizationId: scope.organizationId,
          projectId: scope.projectId,
        },
      });

      const rule = await create(scope);

      expect(rule.enabled).toBe(false);

      await prisma.projectMember.deleteMany({
        where: {
          userId: scope.userId,
          projectId: scope.projectId,
          organizationId: scope.organizationId,
        },
      });

      await expect(setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      )).rejects.toThrow('Workflow access denied');
    });

    it('denies employee rule management', async () => {
      const scope = await fixture();
      const rule = await create(scope);

      await prisma.projectMember.create({
        data: {
          userId: scope.userId,
          organizationId: scope.organizationId,
          projectId: scope.projectId,
        },
      });

      await prisma.organizationMember.update({
        where: {
          userId_organizationId: {
            userId: scope.userId,
            organizationId: scope.organizationId,
          },
        },
        data: { role: Role.EMPLOYEE },
      });

      await expect(listWorkflowRules(service, scope))
        .rejects.toThrow('Workflow access denied');

      await expect(setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      )).rejects.toThrow('Workflow access denied');
    });

    it('prevents concurrent duplicate rule creation', async () => {
      const scope = await fixture();

      const results = await Promise.allSettled([
        create(scope),
        create(scope),
        create(scope),
        create(scope),
      ]);

      expect(results.filter(
        result => result.status === 'fulfilled',
      )).toHaveLength(1);

      expect(results.filter(
        result => result.status === 'rejected',
      )).toHaveLength(3);

      expect(await listWorkflowRules(service, scope))
        .toHaveLength(1);
    });

    it('rejects incompatible actions at database level', async () => {
      const scope = await fixture();

      const rule = await create(scope);

      await expect(prisma.$executeRaw`
        UPDATE "WorkflowRule"
        SET "action" = 'NOTIFY_ASSIGNEE'
        WHERE "id" = ${rule.id}
      `).rejects.toThrow();

      const current = await prisma.workflowRule.findUnique({
        where: { id: rule.id },
      });

      expect(current?.action)
        .toBe('NOTIFY_PROJECT_MANAGERS');
    });

    it('enforces execution history scope and deduplication', async () => {
      const a = await fixture();
      const b = await fixture();

      const rule = await create(a);

      const task = await prisma.task.create({
        data: {
          organizationId: a.organizationId,
          projectId: a.projectId,
          createdById: a.userId,
          title: 'Synthetic workflow task',
        },
      });

      const eventKey = `event-${randomUUID()}`;

      const data = {
        organizationId: a.organizationId,
        projectId: a.projectId,
        taskId: task.id,
        ruleId: rule.id,
        ruleRevision: rule.revision,
        trigger: rule.trigger,
        eventKey,
        dedupeKey: workflowDedupeKey(
          rule.id, eventKey, task.id, a.userId,
        ),
        recipientId: a.userId,
        outcome: 'NOTIFIED' as const,
      };

      await prisma.workflowExecution.create({ data });

      await expect(
        prisma.workflowExecution.create({ data }),
      ).rejects.toThrow();

      await expect(
        prisma.workflowExecution.create({
          data: {
            ...data,
            organizationId: b.organizationId,
            projectId: b.projectId,
            dedupeKey: 'a'.repeat(64),
          },
        }),
      ).rejects.toThrow();

      await deleteWorkflowRule(service, a, rule.id);

      expect(await prisma.workflowExecution.count({
        where: {
          organizationId: a.organizationId,
          projectId: a.projectId,
          ruleId: rule.id,
        },
      })).toBe(1);
    });


    async function engineFixture(
      trigger = 'HIGH_PRIORITY_TASK_CREATED',
      action = 'NOTIFY_PROJECT_MANAGERS',
    ) {
      const scope = await fixture();

      const manager = await prisma.user.create({
        data: {
          name: 'Synthetic Workflow Manager',
          email: `${randomUUID()}@example.invalid`,
          passwordHash: 'synthetic-only',
        },
      });

      await prisma.organizationMember.create({
        data: {
          organizationId: scope.organizationId,
          userId: manager.id,
          role: Role.MANAGER,
        },
      });

      await prisma.projectMember.create({
        data: {
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          userId: manager.id,
        },
      });

      const rule = await createWorkflowRule(
        service, scope, trigger, action,
      );

      await setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      );

      const task = await prisma.task.create({
        data: {
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          createdById: scope.userId,
          title: 'Synthetic automation task',
          priority: 'HIGH',
          assigneeId: manager.id,
        },
      });

      const event = {
        eventId: `created-${task.id}`,
        organizationId: scope.organizationId,
        taskId: task.id,
        actorId: scope.userId,
        eventType: 'TASK_CREATED',
        occurredAt: new Date().toISOString(),
        workflow: {
          version: 1,
          projectId: scope.projectId,
          priority: 'HIGH' as string | null,
          assigneeId: manager.id,
          previousStatus: null as string | null,
          newStatus: null as string | null,
          alreadyNotified: [] as string[],
        },
      };

      return { scope, manager, rule, task, event };
    }

    async function notifications(taskId: string) {
      return prisma.notification.findMany({
        where: { taskId },
      });
    }

    async function executions(taskId: string) {
      return prisma.workflowExecution.findMany({
        where: { taskId },
      });
    }

    it('notifies only authorized managers exactly once under duplicate delivery', async () => {
      const a = await engineFixture();
      const b = await engineFixture();

      await Promise.all(
        Array.from({ length: 5 }, () =>
          processWorkflowTaskEvent(service, a.event),
        ),
      );

      const notices = await notifications(a.task.id);

      expect(notices).toHaveLength(1);
      expect(notices[0]?.recipientId).toBe(a.manager.id);
      expect(notices[0]?.type).toBe('WORKFLOW_AUTOMATION');

      expect(await executions(a.task.id)).toHaveLength(1);

      expect(await notifications(b.task.id)).toHaveLength(0);
    });

    it('reuses existing assignment notification without duplication', async () => {
      const a = await engineFixture(
        'TASK_ASSIGNED', 'NOTIFY_ASSIGNEE',
      );

      await prisma.notification.create({
        data: {
          organizationId: a.scope.organizationId,
          taskId: a.task.id,
          recipientId: a.manager.id,
          type: 'TASK_ASSIGNED',
          message: 'Existing assignment notification',
        },
      });

      a.event.eventType = 'TASK_ASSIGNED';
      a.event.workflow.priority = null;
      a.event.workflow.alreadyNotified = [a.manager.id];

      await processWorkflowTaskEvent(service, a.event);
      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(a.task.id)).toHaveLength(1);

      const history = await executions(a.task.id);

      expect(history).toHaveLength(1);
      expect(history[0]?.outcome).toBe('REUSED_NOTIFICATION');
    });

    it('notifies assignee when no existing assignment notification exists', async () => {
      const a = await engineFixture(
        'TASK_ASSIGNED', 'NOTIFY_ASSIGNEE',
      );

      await processWorkflowTaskEvent(service, a.event);

      const notices = await notifications(a.task.id);

      expect(notices).toHaveLength(1);
      expect(notices[0]?.recipientId).toBe(a.manager.id);
    });

    it('notifies managers when a task enters review', async () => {
      const a = await engineFixture('TASK_ENTERED_REVIEW');

      await prisma.task.update({
        where: { id: a.task.id },
        data: { status: 'IN_REVIEW' },
      });

      a.event.eventType = 'TASK_STATUS_CHANGED';
      a.event.workflow.priority = null;
      a.event.workflow.previousStatus = 'IN_PROGRESS';
      a.event.workflow.newStatus = 'IN_REVIEW';

      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(a.task.id)).toHaveLength(1);
    });

    it('skips stale review events', async () => {
      const a = await engineFixture('TASK_ENTERED_REVIEW');

      a.event.eventType = 'TASK_STATUS_CHANGED';
      a.event.workflow.priority = null;
      a.event.workflow.previousStatus = 'IN_PROGRESS';
      a.event.workflow.newStatus = 'IN_REVIEW';

      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(a.task.id)).toHaveLength(0);

      const history = await executions(a.task.id);
      expect(history[0]?.reason).toBe('STALE_REVIEW');
    });

    it('rejects cross-project event scope', async () => {
      const a = await engineFixture();
      const b = await engineFixture();

      await processWorkflowTaskEvent(service, {
        ...a.event,
        organizationId: b.scope.organizationId,
        workflow: {
          ...a.event.workflow,
          projectId: b.scope.projectId,
        },
      });

      expect(await notifications(a.task.id)).toHaveLength(0);
      expect(await executions(a.task.id)).toHaveLength(0);
    });

    it('does not notify managers after project membership revocation', async () => {
      const a = await engineFixture();

      // Keep the organization membership, but remove the
      // assignee link before removing project membership.
      await prisma.task.update({
        where: { id: a.task.id },
        data: { assigneeId: null },
      });

      await prisma.projectMember.deleteMany({
        where: {
          projectId: a.scope.projectId,
          organizationId: a.scope.organizationId,
          userId: a.manager.id,
        },
      });

      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(a.task.id)).toHaveLength(0);
      expect((await executions(a.task.id))[0]?.reason)
        .toBe('NO_ELIGIBLE_RECIPIENT');
    });

    it('does not execute disabled or obsolete rule events', async () => {
      const a = await engineFixture();

      await setWorkflowRuleEnabled(
        service, a.scope, a.rule.id, false,
      );

      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(a.task.id)).toHaveLength(0);

      await setWorkflowRuleEnabled(
        service, a.scope, a.rule.id, true,
      );

      await processWorkflowTaskEvent(service, {
        ...a.event,
        occurredAt: '2020-01-01T00:00:00Z',
      });

      expect(await notifications(a.task.id)).toHaveLength(0);
    });

    it('ignores archived projects and soft-deleted tasks', async () => {
      const a = await engineFixture();
      const b = await engineFixture();

      await prisma.project.update({
        where: { id: a.scope.projectId },
        data: { status: 'ARCHIVED' },
      });

      await prisma.task.update({
        where: { id: b.task.id },
        data: { deletedAt: new Date() },
      });

      await processWorkflowTaskEvent(service, a.event);
      await processWorkflowTaskEvent(service, b.event);

      expect(await notifications(a.task.id)).toHaveLength(0);
      expect(await notifications(b.task.id)).toHaveLength(0);
    });


    it('notifies the dependent assignee only after all blockers complete', async () => {
      const a = await engineFixture(
        'DEPENDENCY_UNBLOCKED',
        'NOTIFY_UNBLOCKED_ASSIGNEE',
      );

      const dependent = await prisma.task.create({
        data: {
          organizationId: a.scope.organizationId,
          projectId: a.scope.projectId,
          createdById: a.scope.userId,
          assigneeId: a.manager.id,
          title: 'Synthetic dependent',
        },
      });

      const blocker = await prisma.task.create({
        data: {
          organizationId: a.scope.organizationId,
          projectId: a.scope.projectId,
          createdById: a.scope.userId,
          title: 'Second blocker',
        },
      });

      for (const blockingTaskId of [
        a.task.id, blocker.id,
      ]) {
        await prisma.taskDependency.create({
          data: {
            organizationId: a.scope.organizationId,
            projectId: a.scope.projectId,
            taskId: dependent.id,
            blockingTaskId,
          },
        });
      }

      a.event.eventType = 'TASK_STATUS_CHANGED';
      a.event.workflow.priority = null;
      a.event.workflow.previousStatus = 'IN_REVIEW';
      a.event.workflow.newStatus = 'DONE';

      await prisma.task.update({
        where: { id: a.task.id },
        data: { status: 'DONE' },
      });

      a.event.occurredAt = new Date().toISOString();

      await processWorkflowTaskEvent(service, a.event);

      expect(await notifications(dependent.id))
        .toHaveLength(0);

      await prisma.task.update({
        where: { id: blocker.id },
        data: { status: 'DONE' },
      });

      const secondEvent = {
        ...a.event,
        eventId: `status-${blocker.id}-${randomUUID()}`,
        taskId: blocker.id,
        occurredAt: new Date().toISOString(),
      };

      await Promise.all([
        processWorkflowTaskEvent(service, secondEvent),
        processWorkflowTaskEvent(service, secondEvent),
        processWorkflowTaskEvent(service, a.event),
      ]);

      const notices = await notifications(dependent.id);

      expect(notices).toHaveLength(1);
      expect(notices[0]?.recipientId).toBe(a.manager.id);

      expect(await executions(dependent.id))
        .toHaveLength(1);
    });

    async function overdueFixture() {
      const a = await engineFixture(
        'TASK_OVERDUE',
        'NOTIFY_PROJECT_MANAGERS',
      );

      const now = Date.now();

      // Simulate a deadline crossing without waiting in QA.
      await prisma.workflowRule.update({
        where: { id: a.rule.id },
        data: { effectiveAt: new Date(now - 120000) },
      });

      await prisma.task.update({
        where: { id: a.task.id },
        data: { dueDate: new Date(now - 60000) },
      });

      return a;
    }

    it('deduplicates concurrent overdue scheduler executions', async () => {
      const a = await overdueFixture();

      const candidates =
        await findOverdueWorkflowCandidates(service);

      const candidate = candidates.find(
        item => item.id === a.task.id,
      );

      expect(candidate).toBeDefined();

      await Promise.all(
        Array.from({ length: 5 }, () =>
          executeOverdueWorkflow(service, candidate!),
        ),
      );

      const notices = await notifications(a.task.id);

      expect(notices).toHaveLength(1);
      expect(notices[0]?.recipientId).toBe(a.manager.id);

      expect(await executions(a.task.id)).toHaveLength(1);

      expect(
        (await findOverdueWorkflowCandidates(service))
          .some(item => item.id === a.task.id),
      ).toBe(false);
    });

    it('rejects overdue candidates after task completion or deadline changes', async () => {
      const a = await overdueFixture();
      const b = await overdueFixture();

      const candidates =
        await findOverdueWorkflowCandidates(service);

      const first = candidates.find(
        item => item.id === a.task.id,
      );

      const second = candidates.find(
        item => item.id === b.task.id,
      );

      expect(first).toBeDefined();
      expect(second).toBeDefined();

      await prisma.task.update({
        where: { id: a.task.id },
        data: { status: 'DONE' },
      });

      await prisma.task.update({
        where: { id: b.task.id },
        data: {
          dueDate: new Date(Date.now() + 3600000),
        },
      });

      await executeOverdueWorkflow(service, first!);
      await executeOverdueWorkflow(service, second!);

      expect(await notifications(a.task.id)).toHaveLength(0);
      expect(await notifications(b.task.id)).toHaveLength(0);
    });

    it('rejects overdue candidates after rule revocation', async () => {
      const a = await overdueFixture();

      const candidate = (
        await findOverdueWorkflowCandidates(service)
      ).find(item => item.id === a.task.id);

      expect(candidate).toBeDefined();

      await setWorkflowRuleEnabled(
        service, a.scope, a.rule.id, false,
      );

      await setWorkflowRuleEnabled(
        service, a.scope, a.rule.id, true,
      );

      await executeOverdueWorkflow(service, candidate!);

      expect(await notifications(a.task.id)).toHaveLength(0);

      expect(
        (await findOverdueWorkflowCandidates(service))
          .some(item => item.id === a.task.id),
      ).toBe(false);
    });


    it('rolls back overdue execution and recovers after database failure', async () => {
      const a = await overdueFixture();

      const candidate = (
        await findOverdueWorkflowCandidates(service)
      ).find(item => item.id === a.task.id);

      expect(candidate).toBeDefined();

      // The existing beforeAll guard restricts this test
      // to the disposable integration database.
      await prisma.$executeRaw`
        ALTER TABLE "Notification"
        ADD CONSTRAINT "qa_overdue_notification_failure"
        CHECK ("type" <> 'WORKFLOW_AUTOMATION')
        NOT VALID
      `;

      try {
        await expect(
          executeOverdueWorkflow(service, candidate!),
        ).rejects.toThrow();

        expect(await notifications(a.task.id))
          .toHaveLength(0);

        expect(await executions(a.task.id))
          .toHaveLength(0);

        // Failed executions must remain eligible for a later sweep.
        expect(
          (await findOverdueWorkflowCandidates(service))
            .some(item => item.id === a.task.id),
        ).toBe(true);

      } finally {
        await prisma.$executeRaw`
          ALTER TABLE "Notification"
          DROP CONSTRAINT "qa_overdue_notification_failure"
        `;
      }

      await Promise.all([
        executeOverdueWorkflow(service, candidate!),
        executeOverdueWorkflow(service, candidate!),
        executeOverdueWorkflow(service, candidate!),
      ]);

      const notices = await notifications(a.task.id);
      const history = await executions(a.task.id);

      expect(notices).toHaveLength(1);
      expect(notices[0]?.recipientId).toBe(a.manager.id);
      expect(history).toHaveLength(1);
      expect(history[0]?.outcome).toBe('NOTIFIED');

      expect(
        (await findOverdueWorkflowCandidates(service))
          .some(item => item.id === a.task.id),
      ).toBe(false);
    });

    it('rejects rule management in archived projects', async () => {
      const scope = await fixture();
      const rule = await create(scope);

      await prisma.project.update({
        where: { id: scope.projectId },
        data: { status: 'ARCHIVED' },
      });

      await expect(setWorkflowRuleEnabled(
        service, scope, rule.id, true,
      )).rejects.toThrow('Workflow access denied');

      await expect(listWorkflowRules(service, scope))
        .rejects.toThrow('Workflow access denied');
    });
  },
);
