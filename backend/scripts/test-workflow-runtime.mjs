import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const databaseUrl =
  process.env.TASKFORGE_RAG_QA_DATABASE_URL;

const redisPort =
  process.env.TASKFORGE_RAG_QA_REDIS_PORT;

const redisPassword =
  process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;

const db = new URL(databaseUrl);

assert.equal(db.protocol, 'postgresql:');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.username, 'rag_qa');
assert.equal(db.pathname, '/taskforge_rag_qa');
assert.ok(db.port);
assert.equal(process.env.DATABASE_URL, databaseUrl);
assert.match(redisPassword, /^[a-f0-9]{48}$/);
assert.ok(Number(redisPort) > 0 && Number(redisPort) <= 65535);

// Never load existing application credentials.
for (const name of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'LANG', 'TZ'].includes(name)) {
    delete process.env[name];
  }
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: databaseUrl,
  JWT_ACCESS_SECRET: randomBytes(48).toString('hex'),
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: redisPort,
  REDIS_PASSWORD: redisPassword,
  REDIS_TLS: 'false',
  AI_PLANNER_PROVIDER: 'disabled',
  AI_ASSISTANT_ENABLED: 'false',
  GITHUB_INTEGRATION_ENABLED: 'false',
  GITHUB_WEBHOOK_ENABLED: 'false',
  WORKFLOW_AUTOMATION_ENABLED: 'true',
});

const originalDirectory = process.cwd();

const isolatedDirectory = mkdtempSync(
  join(tmpdir(), 'workflow-runtime-'),
);

process.chdir(isolatedDirectory);

let app;
let worker;
let stage = 'runtime imports';

async function waitFor(check, label) {
  const deadline = Date.now() + 45000;

  while (Date.now() < deadline) {
    if (await check()) return;

    await sleep(250);
  }

  throw new Error(`Timeout: ${label}`);
}

try {
  await import('reflect-metadata');

  const { NestFactory } = await import('@nestjs/core');

  const { JwtService } = await import('@nestjs/jwt');


  const { getQueueToken } = await import('@nestjs/bullmq');

  const { AppModule } =
    await import('../dist/app.module.js');

  const { QueuesWorkerModule } =
    await import('../dist/queues/queues-worker.module.js');

  const { PrismaService } =
    await import('../dist/prisma/prisma.service.js');

  const { TasksService } =
    await import('../dist/tasks/tasks.service.js');

  stage = 'API module bootstrap';

  app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });

  await app.listen(0, '127.0.0.1');

  console.log('PASS: Actual NestJS API module started');

  {
    const { GraphQLSchemaHost } = await import('@nestjs/graphql');
    const { parse, validate } = await import('graphql');
    const { readFileSync } = await import('node:fs');

    const schema = app.get(GraphQLSchemaHost).schema;

    const source = readFileSync(
      new URL(
        '../../frontend/src/features/workflow-automation/workflow.graphql.ts',
        import.meta.url,
      ),
      'utf8',
    );

    const documents = [...source.matchAll(/gql`([\s\S]*?)`/g)];

    assert.equal(documents.length, 4);

    for (const document of documents) {
      const ast = parse(document[1]);
      const errors = validate(schema, ast);

      if (errors.length) {
        for (const error of errors) {
          console.error(error.message);
        }

        throw new Error('Frontend GraphQL contract mismatch');
      }
    }

    console.log('PASS: All four frontend GraphQL documents match actual backend schema');

    const panel = readFileSync(
      new URL(
        '../../frontend/src/features/workflow-automation/WorkflowPanel.tsx',
        import.meta.url,
      ),
      'utf8',
    );

    const pairs = [...panel.matchAll(
      /trigger: '([A-Z_]+)',\s*action: '([A-Z_]+)'/g,
    )];

    assert.equal(pairs.length, 5);
    assert.equal(new Set(pairs.map(pair => pair[1])).size, 5);

    const { validateWorkflowRule } = await import(
      '../dist/workflow-automation/workflow-validation.js'
    );

    for (const pair of pairs) {
      validateWorkflowRule(pair[1], pair[2]);
    }

    console.log('PASS: All five frontend templates match backend action allowlist');
  }


  const prisma = app.get(PrismaService);
  const tasks = app.get(TasksService);

  stage = 'synthetic project fixtures';

  const admin = await prisma.user.create({
    data: {
      name: 'Synthetic Workflow Admin',
      email: `${randomUUID()}@example.invalid`,
      passwordHash: 'synthetic-only',
    },
  });

  const manager = await prisma.user.create({
    data: {
      name: 'Synthetic Workflow Manager',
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

  await prisma.organizationMember.createMany({
    data: [
      {
        organizationId: organization.id,
        userId: admin.id,
        role: 'ADMIN',
      },
      {
        organizationId: organization.id,
        userId: manager.id,
        role: 'MANAGER',
      },
    ],
  });

  const project = await prisma.project.create({
    data: {
      organizationId: organization.id,
      createdById: admin.id,
      name: 'Synthetic Workflow Project',
    },
  });

  await prisma.projectMember.create({
    data: {
      organizationId: organization.id,
      projectId: project.id,
      userId: manager.id,
    },
  });

  stage = 'GraphQL workflow authorization';

  const jwt = new JwtService({
    secret: process.env.JWT_ACCESS_SECRET,
  });

  function tokenFor(userId) {
    return jwt.sign(
      { sub: userId },
      { algorithm: 'HS256', expiresIn: 600 },
    );
  }

  const adminToken = tokenFor(admin.id);
  const managerToken = tokenFor(manager.id);

  const employee = await prisma.user.create({
    data: {
      name: 'Synthetic Workflow Employee',
      email: `${randomUUID()}@example.invalid`,
      passwordHash: 'synthetic-only',
    },
  });

  await prisma.organizationMember.create({
    data: {
      organizationId: organization.id,
      userId: employee.id,
      role: 'EMPLOYEE',
    },
  });

  await prisma.projectMember.create({
    data: {
      organizationId: organization.id,
      projectId: project.id,
      userId: employee.id,
    },
  });

  const employeeToken = tokenFor(employee.id);

  const otherOrganization =
    await prisma.organization.create({
      data: {
        name: 'Other Synthetic Tenant',
        slug: `other-${randomUUID()}`,
      },
    });

  await prisma.organizationMember.create({
    data: {
      organizationId: otherOrganization.id,
      userId: employee.id,
      role: 'ADMIN',
    },
  });

  const otherProject = await prisma.project.create({
    data: {
      organizationId: otherOrganization.id,
      createdById: employee.id,
      name: 'Other Synthetic Project',
    },
  });

  const variables = {
    organizationId: organization.id,
    projectId: project.id,
  };

  const otherScope = {
    organizationId: otherOrganization.id,
    projectId: otherProject.id,
  };

  const endpoint = `${await app.getUrl()}/graphql`;

  async function graphql(
    query,
    variables,
    token = adminToken,
  ) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token
          ? { authorization: `Bearer ${token}` }
          : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000),
    });

    return response.json();
  }

  function success(result, field) {
    assert.ok(
      !result.errors?.length,
      `${field} failed`,
    );

    assert.ok(
      result.data?.[field] != null,
      `${field} missing`,
    );

    return result.data[field];
  }

  function denied(result) {
    assert.ok(
      result.errors?.length,
      'Expected GraphQL denial',
    );
  }

  const rulesQuery = `
    query($organizationId: ID!, $projectId: ID!) {
      workflowRules(
        organizationId: $organizationId
        projectId: $projectId
      ) {
        id trigger action enabled effectiveAt
      }
    }
  `;

  const createMutation = `
    mutation(
      $organizationId: ID!
      $projectId: ID!
      $trigger: String!
      $action: String!
    ) {
      createWorkflowRule(
        organizationId: $organizationId
        projectId: $projectId
        trigger: $trigger
        action: $action
      ) {
        id trigger action enabled
      }
    }
  `;

  const toggleMutation = `
    mutation(
      $organizationId: ID!
      $projectId: ID!
      $ruleId: ID!
      $enabled: Boolean!
    ) {
      setWorkflowRuleEnabled(
        organizationId: $organizationId
        projectId: $projectId
        ruleId: $ruleId
        enabled: $enabled
      ) {
        id enabled
      }
    }
  `;

  denied(await graphql(
    rulesQuery, variables, null,
  ));

  denied(await graphql(
    rulesQuery, variables, employeeToken,
  ));

  denied(await graphql(
    rulesQuery, otherScope,
  ));

  assert.deepEqual(success(
    await graphql(
      rulesQuery, variables, managerToken,
    ),
    'workflowRules',
  ), []);

  denied(await graphql(createMutation, {
    ...variables,
    trigger: 'TASK_OVERDUE',
    action: 'NOTIFY_PROJECT_MANAGERS',
  }, employeeToken));

  denied(await graphql(createMutation, {
    ...variables,
    trigger: 'TASK_OVERDUE',
    action: 'NOTIFY_ASSIGNEE',
  }));

  console.log('PASS: GraphQL authentication, RBAC and tenant isolation');
  console.log('PASS: Invalid workflow action rejected');

  stage = 'GraphQL workflow creation and activation';

  const createdRules = [];

  for (const trigger of [
    'HIGH_PRIORITY_TASK_CREATED',
    'TASK_OVERDUE',
  ]) {
    const rule = success(
      await graphql(createMutation, {
        ...variables,
        trigger,
        action: 'NOTIFY_PROJECT_MANAGERS',
      }, managerToken),
      'createWorkflowRule',
    );

    assert.equal(rule.enabled, false);

    createdRules.push(rule);

    denied(await graphql(toggleMutation, {
      ...otherScope,
      ruleId: rule.id,
      enabled: true,
    }, employeeToken));

    denied(await graphql(toggleMutation, {
      ...variables,
      ruleId: rule.id,
      enabled: true,
    }, employeeToken));

    const enabled = success(
      await graphql(toggleMutation, {
        ...variables,
        ruleId: rule.id,
        enabled: true,
      }),
      'setWorkflowRuleEnabled',
    );

    assert.equal(enabled.enabled, true);
  }

  denied(await graphql(createMutation, {
    ...variables,
    trigger: 'TASK_OVERDUE',
    action: 'NOTIFY_PROJECT_MANAGERS',
  }));

  const rules = success(
    await graphql(rulesQuery, variables),
    'workflowRules',
  );

  assert.equal(rules.length, 2);
  assert.ok(rules.every(rule => rule.enabled));

  console.log('PASS: Actual GraphQL rule creation and activation');
  console.log('PASS: Duplicate workflow rule rejected');

  stage = 'actual task creation';

  const task = await tasks.create(admin.id, {
    organizationId: organization.id,
    projectId: project.id,
    title: 'Synthetic high-priority task',
    priority: 'HIGH',
  });

  const outbox = await prisma.outboxEvent.findFirst({
    where: {
      eventType: 'TASK_CREATED',
      payload: {
        path: ['taskId'],
        equals: task.id,
      },
    },
  });

  assert.ok(outbox);
  assert.equal(outbox.publishedAt, null);
  assert.equal(outbox.payload.workflow.version, 1);
  assert.equal(outbox.payload.workflow.priority, 'HIGH');
  assert.equal(
    outbox.payload.workflow.projectId,
    project.id,
  );

  console.log('PASS: Actual task service persisted workflow event');

  stage = 'overdue scheduler fixture';

  // Create an ordinary task whose deadline crosses
  // after rule activation.
  const overdueTask = await tasks.create(admin.id, {
    organizationId: organization.id,
    projectId: project.id,
    title: 'Synthetic overdue task',
    priority: 'MEDIUM',
    dueDate: new Date(Date.now() + 1000),
  });

  // No assignee or external email delivery required.
  await sleep(1200);

  stage = 'actual worker bootstrap';

  worker = await NestFactory.createApplicationContext(
    QueuesWorkerModule,
    {
      logger: ['error', 'warn'],
      abortOnError: false,
    },
  );

  const queue = worker.get(getQueueToken('taskforge'));

  console.log('PASS: Actual NestJS worker started');

  async function notifications(taskId) {
    return prisma.notification.findMany({
      where: {
        organizationId: organization.id,
        taskId,
        type: 'WORKFLOW_AUTOMATION',
      },
    });
  }

  async function executions(taskId) {
    return prisma.workflowExecution.findMany({
      where: {
        organizationId: organization.id,
        projectId: project.id,
        taskId,
      },
    });
  }

  stage = 'outbox and BullMQ delivery';

  const jobId = `task-event-${outbox.payload.eventId}`;

  await waitFor(async () => {
    const stored = await prisma.outboxEvent.findUnique({
      where: { id: outbox.id },
    });

    const job = await queue.getJob(jobId);

    return Boolean(
      stored?.publishedAt &&
      job &&
      await job.getState() === 'completed',
    );
  }, 'outbox publication and worker execution');

  const originalNotices = await notifications(task.id);
  const originalHistory = await executions(task.id);

  assert.equal(originalNotices.length, 1);
  assert.equal(originalNotices[0].recipientId, manager.id);

  assert.equal(originalHistory.length, 1);
  assert.equal(originalHistory[0].outcome, 'NOTIFIED');

  console.log('PASS: PostgreSQL -> Outbox -> Redis -> BullMQ -> Worker');
  console.log('PASS: Authorized notification and execution history');

  stage = 'duplicate BullMQ delivery';

  // A fresh queue job ID deliberately bypasses queue-level
  // deduplication to test database-level idempotency.
  const replayId = `workflow-replay-${randomUUID()}`;

  await queue.add('task-event', outbox.payload, {
    jobId: replayId,
    attempts: 1,
  });

  await waitFor(async () => {
    const job = await queue.getJob(replayId);

    return job && await job.getState() === 'completed';
  }, 'duplicate delivery');

  assert.equal((await notifications(task.id)).length, 1);
  assert.equal((await executions(task.id)).length, 1);

  console.log('PASS: Replayed BullMQ delivery cannot duplicate notification');

  stage = 'actual overdue scheduler';

  await waitFor(async () => {
    return (await notifications(overdueTask.id)).length === 1;
  }, 'overdue scheduler notification');

  const overdueHistory = await executions(overdueTask.id);
  const overdueNotices = await notifications(overdueTask.id);

  assert.equal(overdueHistory.length, 1);
  assert.equal(overdueHistory[0].trigger, 'TASK_OVERDUE');
  assert.equal(overdueNotices[0].recipientId, manager.id);

  console.log('PASS: Actual overdue scheduler generated notification');

  stage = 'GraphQL execution history';

  const historyQuery = `
    query(
      $organizationId: ID!
      $projectId: ID!
      $after: String
    ) {
      workflowExecutions(
        organizationId: $organizationId
        projectId: $projectId
        after: $after
      ) {
        items {
          id taskId ruleId trigger outcome reason createdAt
        }
        hasMore
        nextCursor
      }
    }
  `;

  const history = success(
    await graphql(historyQuery, variables),
    'workflowExecutions',
  );

  assert.equal(history.items.length, 2);

  assert.deepEqual(
    new Set(history.items.map(item => item.taskId)),
    new Set([task.id, overdueTask.id]),
  );

  denied(await graphql(
    historyQuery, variables, employeeToken,
  ));

  denied(await graphql(
    historyQuery, otherScope,
  ));

  denied(await graphql(historyQuery, {
    ...variables,
    after: 'invalid-cursor',
  }));

  console.log('PASS: Authorized GraphQL execution history');

  stage = 'history cursor pagination';

  const rule = await prisma.workflowRule.findUniqueOrThrow({
    where: { id: createdRules[0].id },
  });

  // Synthetic history only, inside the disposable database.
  // Equal timestamps exercise the ID tie-breaker.
  const timestamp = new Date('2020-01-01T00:00:00Z');

  await prisma.workflowExecution.createMany({
    data: Array.from({ length: 21 }, () => ({
      organizationId: organization.id,
      projectId: project.id,
      taskId: task.id,
      ruleId: rule.id,
      ruleRevision: rule.revision,
      trigger: rule.trigger,
      eventKey: `qa-history-${randomUUID()}`,
      dedupeKey: randomBytes(32).toString('hex'),
      outcome: 'SKIPPED',
      reason: 'NO_ELIGIBLE_RECIPIENT',
      createdAt: timestamp,
    })),
  });

  const first = success(
    await graphql(historyQuery, variables),
    'workflowExecutions',
  );

  assert.equal(first.items.length, 20);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);

  const second = success(
    await graphql(historyQuery, {
      ...variables,
      after: first.nextCursor,
    }),
    'workflowExecutions',
  );

  assert.equal(second.items.length, 3);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextCursor, null);

  const ids = [
    ...first.items,
    ...second.items,
  ].map(item => item.id);

  assert.equal(new Set(ids).size, 23);

  console.log('PASS: History pagination without duplicate records');

  stage = 'GraphQL rule deactivation';

  const disabled = success(
    await graphql(toggleMutation, {
      ...variables,
      ruleId: createdRules[0].id,
      enabled: false,
    }),
    'setWorkflowRuleEnabled',
  );

  assert.equal(disabled.enabled, false);

  // Restore the rule so the existing feature-flag
  // test verifies the global switch independently.
  const restored = success(
    await graphql(toggleMutation, {
      ...variables,
      ruleId: createdRules[0].id,
      enabled: true,
    }),
    'setWorkflowRuleEnabled',
  );

  assert.equal(restored.enabled, true);

  console.log('PASS: GraphQL rule deactivation and reactivation');


  stage = 'actual BullMQ retry after database failure';

  // Safety guard: fault injection is permitted only in disposable QA.
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATABASE_URL, databaseUrl);
  assert.equal(db.hostname, '127.0.0.1');
  assert.equal(db.username, 'rag_qa');
  assert.equal(db.pathname, '/taskforge_rag_qa');

  // Reject new workflow notifications at the database level.
  // Existing records remain untouched.
  await prisma.$executeRaw`
    ALTER TABLE "Notification"
    ADD CONSTRAINT "qa_workflow_notification_failure"
    CHECK ("type" <> 'WORKFLOW_AUTOMATION')
    NOT VALID
  `;

  let retryTask;
  let retryJobId;

  try {
    retryTask = await tasks.create(admin.id, {
      organizationId: organization.id,
      projectId: project.id,
      title: 'Synthetic workflow retry task',
      priority: 'HIGH',
    });

    retryJobId = `task-event-created-${retryTask.id}`;

    await waitFor(async () => {
      const job = await queue.getJob(retryJobId);

      return Boolean(
        job &&
        job.attemptsMade >= 1 &&
        await job.getState() === 'delayed'
      );
    }, 'automatic retry after database failure');

    const failedAttempt = await queue.getJob(retryJobId);

    assert.equal(failedAttempt.opts.attempts, 5);
    assert.equal(
      failedAttempt.failedReason,
      'Workflow execution failed',
    );

    assert.ok(
      failedAttempt.stacktrace.every(
        entry =>
          !entry.includes('Synthetic workflow retry task') &&
          !entry.includes('Failing row contains') &&
          !entry.includes('PrismaClientUnknownRequestError'),
      ),
    );

    console.log('PASS: Persisted BullMQ failure details are sanitized');

    assert.equal(
      (await notifications(retryTask.id)).length,
      0,
    );

    assert.equal(
      (await executions(retryTask.id)).length,
      0,
    );

    console.log('PASS: Real database failure rolled back notification and execution history');
    console.log('PASS: BullMQ automatically scheduled retry');

  } finally {
    // Remove only the temporary QA fault-injection constraint.
    await prisma.$executeRaw`
      ALTER TABLE "Notification"
      DROP CONSTRAINT "qa_workflow_notification_failure"
    `;
  }

  await waitFor(async () => {
    const job = await queue.getJob(retryJobId);

    return Boolean(
      job && await job.getState() === 'completed'
    );
  }, 'successful automatic retry');

  const recoveredNotices = await notifications(retryTask.id);
  const recoveredHistory = await executions(retryTask.id);

  assert.equal(recoveredNotices.length, 1);
  assert.equal(recoveredNotices[0].recipientId, manager.id);
  assert.equal(recoveredHistory.length, 1);
  assert.equal(recoveredHistory[0].outcome, 'NOTIFIED');

  console.log('PASS: Automatic retry recovered notification and history');

  const recoveredJob = await queue.getJob(retryJobId);
  const recoveryReplayId = `workflow-recovery-${randomUUID()}`;

  await queue.add('task-event', recoveredJob.data, {
    jobId: recoveryReplayId,
    attempts: 1,
  });

  await waitFor(async () => {
    const job = await queue.getJob(recoveryReplayId);

    return Boolean(
      job && await job.getState() === 'completed'
    );
  }, 'replay after successful recovery');

  assert.equal((await notifications(retryTask.id)).length, 1);
  assert.equal((await executions(retryTask.id)).length, 1);

  console.log('PASS: Recovered workflow remains idempotent');

  stage = 'disabled workflow runtime';

  process.env.WORKFLOW_AUTOMATION_ENABLED = 'false';

  denied(await graphql(rulesQuery, variables));

  denied(await graphql(historyQuery, variables));

  denied(await graphql(createMutation, {
    ...variables,
    trigger: 'TASK_ASSIGNED',
    action: 'NOTIFY_ASSIGNEE',
  }));

  denied(await graphql(toggleMutation, {
    ...variables,
    ruleId: createdRules[0].id,
    enabled: false,
  }));

  console.log('PASS: Disabled feature rejects GraphQL operations');


  const disabledTask = await tasks.create(admin.id, {
    organizationId: organization.id,
    projectId: project.id,
    title: 'Synthetic disabled automation task',
    priority: 'URGENT',
  });

  await waitFor(async () => {
    const job = await queue.getJob(
      `task-event-created-${disabledTask.id}`,
    );

    return job && await job.getState() === 'completed';
  }, 'disabled automation task event');

  assert.equal((await notifications(disabledTask.id)).length, 0);
  assert.equal((await executions(disabledTask.id)).length, 0);

  console.log('PASS: Disabled feature prevents workflow actions');

  console.log('========================================');
  console.log('PASS: ACTUAL WORKFLOW RUNTIME');
  console.log('========================================');

} catch (error) {
  console.error(`FAIL: ${stage}`);
  console.error(error.name);
  process.exitCode = 1;
} finally {
  await worker?.close();
  await app?.close();

  process.chdir(originalDirectory);

  rmSync(isolatedDirectory, {
    recursive: true,
    force: true,
  });
}
