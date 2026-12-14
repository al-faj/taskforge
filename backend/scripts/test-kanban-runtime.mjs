import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const databaseUrl = process.env.TASKFORGE_RAG_QA_DATABASE_URL;
const redisPort = process.env.TASKFORGE_RAG_QA_REDIS_PORT;
const redisPassword = process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;

const db = new URL(databaseUrl);

assert.equal(db.protocol, 'postgresql:');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.username, 'rag_qa');
assert.equal(db.pathname, '/taskforge_rag_qa');
assert.equal(process.env.DATABASE_URL, databaseUrl);
assert.ok(db.port);
assert.match(redisPassword, /^[a-f0-9]{48}$/);
assert.ok(Number(redisPort) > 0 && Number(redisPort) <= 65535);

// Do not load existing production credentials.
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
  FRONTEND_URL: 'https://taskforge.example.invalid',
  AI_PLANNER_PROVIDER: 'disabled',
  AI_ASSISTANT_ENABLED: 'false',
  WORKFLOW_AUTOMATION_ENABLED: 'false',
  GITHUB_INTEGRATION_ENABLED: 'false',
  GITHUB_WEBHOOK_ENABLED: 'false',
});

const originalDirectory = process.cwd();
const isolatedDirectory = mkdtempSync(
  join(tmpdir(), 'email-verification-runtime-'),
);

process.chdir(isolatedDirectory);

let app;
let worker;
let stage = 'runtime imports';

const delivered = [];

try {
  await import('reflect-metadata');

  const { NestFactory } = await import('@nestjs/core');

  const { EmailService } =
    await import('../dist/email/email.service.js');

  // Capture synthetic email inside this isolated process.
  // Never contact SMTP, Brevo or another external provider.
  EmailService.prototype.send = async function (message) {
    delivered.push(message);
  };

  const { AppModule } =
    await import('../dist/app.module.js');

  const { QueuesWorkerModule } =
    await import('../dist/queues/queues-worker.module.js');

  const { PrismaService } =
    await import('../dist/prisma/prisma.service.js');

  const { SafeValidationPipe } =
    await import('../dist/common/graphql/safe-validation.js');

  const { hashPassword } =
    await import('../dist/auth/password.util.js');

  stage = 'actual API startup';

  app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });

  app.useGlobalPipes(new SafeValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));

  await app.listen(0, '127.0.0.1');

  const endpoint = `${await app.getUrl()}/graphql`;

  console.log('PASS: Actual NestJS API startup');

  stage = 'actual worker startup';

  worker = await NestFactory.createApplicationContext(
    QueuesWorkerModule,
    {
      logger: ['error', 'warn'],
      abortOnError: false,
    },
  );

  console.log('PASS: Actual BullMQ worker startup');

  const prisma = app.get(PrismaService);

  async function graphql(query, variables, token) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000),
    });

    return response.json();
  }

  function success(result, field) {
    assert.ok(!result.errors?.length);
    assert.ok(result.data?.[field] != null);
    return result.data[field];
  }

  function denied(result) {
    assert.ok(result.errors?.length);
  }



  const password = 'SyntheticKanbanPassword123!';

  const REGISTER = `
    mutation Register($input: RegisterInput!) {
      register(input: $input) { id email }
    }
  `;

  const LOGIN = `
    mutation Login($input: LoginInput!) {
      login(input: $input) {
        accessToken
        refreshToken
        user { id }
      }
    }
  `;

  const CHANGE = `
    mutation ChangeTaskStatus($input: ChangeTaskStatusInput!) {
      changeTaskStatus(input: $input) {
        id
        organizationId
        projectId
        status
        updatedAt
      }
    }
  `;

  async function loginUser(email) {
    const session = success(
      await graphql(LOGIN, {
        input: { email, password },
      }),
      'login',
    );

    assert.ok(session.accessToken);

    return session;
  }

  async function createWorkspace(name) {
    const email = `${randomUUID()}@example.invalid`;

    const user = success(
      await graphql(REGISTER, {
        input: {
          name: 'Synthetic Workspace Owner',
          email,
          password,
          organizationName: name,
        },
      }),
      'register',
    );

    // Synthetic fixture only: email verification has its own
    // independently verified runtime acceptance suite.

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date() },
    });

    const membership =
      await prisma.organizationMember.findFirstOrThrow({
        where: {
          userId: user.id,
          role: 'ADMIN',
        },
      });

    return {
      user,
      email,
      organizationId: membership.organizationId,
    };
  }

  stage = 'synthetic tenant fixtures';

  const owner = await createWorkspace(
    'Synthetic Kanban Workspace',
  );

  const outsider = await createWorkspace(
    'Synthetic Isolated Workspace',
  );

  const organizationId = owner.organizationId;

  const passwordHash = await hashPassword(password);

  async function createMember(name, role) {
    const user = await prisma.user.create({
      data: {
        name,
        email: `${randomUUID()}@example.invalid`,
        passwordHash,
        emailVerifiedAt: new Date(),
      },
    });

    await prisma.organizationMember.create({
      data: {
        organizationId,
        userId: user.id,
        role,
      },
    });

    return user;
  }

  const employee = await createMember(
    'Synthetic Employee',
    'EMPLOYEE',
  );

  const manager = await createMember(
    'Synthetic Manager',
    'MANAGER',
  );

  const project = await prisma.project.create({
    data: {
      organizationId,
      name: 'Synthetic Kanban Project',
      createdById: owner.user.id,
    },
  });

  async function addProjectMember(userId) {
    return prisma.projectMember.create({
      data: {
        organizationId,
        projectId: project.id,
        userId,
      },
    });
  }

  await addProjectMember(owner.user.id);
  await addProjectMember(employee.id);

  async function createTask(title, assigneeId = null) {
    return prisma.task.create({
      data: {
        organizationId,
        projectId: project.id,
        createdById: owner.user.id,
        title,
        assigneeId,
      },
    });
  }

  const assigned = await createTask(
    'Assigned employee task',
    employee.id,
  );

  const another = await createTask(
    'Task not assigned to employee',
    owner.user.id,
  );

  const concurrent = await createTask(
    'Concurrent movement task',
  );

  stage = 'authenticated runtime sessions';

  const ownerSession = await loginUser(owner.email);
  const employeeSession = await loginUser(employee.email);
  const managerSession = await loginUser(manager.email);
  const outsiderSession = await loginUser(outsider.email);

  async function move(
    session,
    task,
    expectedStatus,
    status,
    requestedOrganizationId = organizationId,
  ) {
    return graphql(
      CHANGE,
      {
        input: {
          organizationId: requestedOrganizationId,
          taskId: task.id,
          expectedStatus,
          status,
        },
      },
      session.accessToken,
    );
  }

  async function assertStatus(taskId, expected) {
    const row = await prisma.task.findUniqueOrThrow({
      where: { id: taskId },
    });

    assert.equal(row.status, expected);
  }

  stage = 'employee assigned task movement';

  assert.equal(success(
    await move(
      employeeSession,
      assigned,
      'TODO',
      'IN_PROGRESS',
    ),
    'changeTaskStatus',
  ).status, 'IN_PROGRESS');

  await assertStatus(assigned.id, 'IN_PROGRESS');

  console.log('PASS: Employee moves own assigned task');

  stage = 'employee ownership enforcement';

  denied(await move(
    employeeSession,
    another,
    'TODO',
    'IN_PROGRESS',
  ));

  await assertStatus(another.id, 'TODO');

  console.log('PASS: Employee cannot move another user task');

  stage = 'manager project membership enforcement';

  denied(await move(
    managerSession,
    another,
    'TODO',
    'IN_PROGRESS',
  ));

  await assertStatus(another.id, 'TODO');

  console.log('PASS: Manager without project membership denied');

  await addProjectMember(manager.id);

  stage = 'employee submits task for review';

  assert.equal(success(
    await move(
      employeeSession,
      assigned,
      'IN_PROGRESS',
      'IN_REVIEW',
    ),
    'changeTaskStatus',
  ).status, 'IN_REVIEW');

  await assertStatus(assigned.id, 'IN_REVIEW');

  stage = 'employee review permission enforcement';

  denied(await move(
    employeeSession,
    assigned,
    'IN_REVIEW',
    'DONE',
  ));

  await assertStatus(assigned.id, 'IN_REVIEW');

  console.log('PASS: Employee cannot approve submitted work');

  stage = 'stale browser status enforcement';

  denied(await move(
    managerSession,
    assigned,
    'TODO',
    'IN_PROGRESS',
  ));

  await assertStatus(assigned.id, 'IN_REVIEW');

  console.log('PASS: Stale status rejected through actual GraphQL API');

  stage = 'authorized manager approval';

  assert.equal(success(
    await move(
      managerSession,
      assigned,
      'IN_REVIEW',
      'DONE',
    ),
    'changeTaskStatus',
  ).status, 'DONE');

  await assertStatus(assigned.id, 'DONE');

  console.log('PASS: Authorized manager approves reviewed task');

  stage = 'cross-tenant movement protection';

  denied(await move(
    outsiderSession,
    another,
    'TODO',
    'IN_PROGRESS',
  ));

  denied(await move(
    outsiderSession,
    another,
    'TODO',
    'IN_PROGRESS',
    outsider.organizationId,
  ));

  await assertStatus(another.id, 'TODO');

  console.log('PASS: Cross-organization task movement denied');

  stage = 'concurrent movement and activity consistency';

  const activityCount = await prisma.taskActivity.count({
    where: {
      organizationId,
      taskId: concurrent.id,
    },
  });

  const results = await Promise.all([
    move(
      ownerSession,
      concurrent,
      'TODO',
      'IN_PROGRESS',
    ),
    move(
      ownerSession,
      concurrent,
      'TODO',
      'IN_PROGRESS',
    ),
  ]);

  const successful = results.filter(result =>
    !result.errors?.length &&
    result.data?.changeTaskStatus?.status === 'IN_PROGRESS',
  );

  const rejected = results.filter(result =>
    Boolean(result.errors?.length),
  );

  assert.equal(successful.length, 1);
  assert.equal(rejected.length, 1);

  await assertStatus(concurrent.id, 'IN_PROGRESS');

  assert.equal(await prisma.taskActivity.count({
    where: {
      organizationId,
      taskId: concurrent.id,
    },
  }), activityCount + 1);

  console.log('PASS: Concurrent requests produce one status change');
  console.log('PASS: No duplicate activity records');

  stage = 'archived project movement protection';

  await prisma.project.update({
    where: { id: project.id },
    data: { status: 'ARCHIVED' },
  });

  denied(await move(
    ownerSession,
    another,
    'TODO',
    'IN_PROGRESS',
  ));

  await assertStatus(another.id, 'TODO');

  console.log('PASS: Archived project task movement denied');

  console.log('PASS: KANBAN END-TO-END RUNTIME');
} catch (error) {
  console.error(`FAIL: ${stage}`);
  console.error(error.name);
  process.exitCode = 1;
} finally {
  try {
    await worker?.close();
  } finally {
    await app?.close();

    process.chdir(originalDirectory);

    try {
      rmdirSync(isolatedDirectory);
    } catch {
      // Leave the temporary directory untouched if it is not empty.
    }
  }
}
