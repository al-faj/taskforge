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


  const SEARCH = `
    query GlobalSearch($input: GlobalSearchInput!) {
      globalSearch(input: $input) {
        organizationId
        projects {
          items { id label projectId }
          hasMore
        }
        tasks {
          items { id label projectId }
          hasMore
        }
        members {
          items { id label projectId }
          hasMore
        }
      }
    }
  `;

  async function search(
    session,
    term = 'needle',
    orgId = organizationId,
    options = {},
  ) {
    return graphql(
      SEARCH,
      {
        input: {
          organizationId: orgId,
          search: term,
          ...options,
        },
      },
      session?.accessToken,
    );
  }

  function ids(page) {
    return page.items.map(item => item.id);
  }

  stage = 'global search synthetic fixtures';

  await prisma.project.update({
    where: { id: project.id },
    data: { name: 'Needle Shared Project' },
  });

  await prisma.task.update({
    where: { id: assigned.id },
    data: { title: 'Needle Shared Task' },
  });

  await prisma.user.update({
    where: { id: employee.id },
    data: { name: 'Needle Employee' },
  });

  await prisma.user.update({
    where: { id: manager.id },
    data: { name: 'Needle Manager' },
  });

  const hidden = await prisma.project.create({
    data: {
      organizationId,
      name: 'Needle Restricted Project',
      createdById: owner.user.id,
    },
  });

  const hiddenTask = await prisma.task.create({
    data: {
      organizationId,
      projectId: hidden.id,
      createdById: owner.user.id,
      title: 'Needle Restricted Task',
    },
  });

  const archived = await prisma.project.create({
    data: {
      organizationId,
      name: 'Needle Archived Project',
      createdById: owner.user.id,
      status: 'ARCHIVED',
    },
  });

  const archivedTask = await prisma.task.create({
    data: {
      organizationId,
      projectId: archived.id,
      createdById: owner.user.id,
      title: 'Needle Archived Task',
    },
  });

  const deleted = await prisma.task.create({
    data: {
      organizationId,
      projectId: project.id,
      createdById: owner.user.id,
      title: 'Needle Deleted Task',
      deletedAt: new Date(),
    },
  });

  stage = 'unauthenticated search rejection';

  denied(await search(null));

  console.log('PASS: Search requires authentication');

  stage = 'admin organization search';

  const admin = success(
    await search(ownerSession),
    'globalSearch',
  );

  assert.equal(admin.organizationId, organizationId);

  assert.ok(ids(admin.projects).includes(project.id));
  assert.ok(ids(admin.projects).includes(hidden.id));
  assert.ok(ids(admin.tasks).includes(assigned.id));
  assert.ok(ids(admin.tasks).includes(hiddenTask.id));
  assert.ok(ids(admin.members).includes(employee.id));
  assert.ok(ids(admin.members).includes(manager.id));

  assert.ok(!ids(admin.projects).includes(archived.id));
  assert.ok(!ids(admin.tasks).includes(archivedTask.id));
  assert.ok(!ids(admin.tasks).includes(deleted.id));

  console.log('PASS: Admin searches active organization resources');
  console.log('PASS: Archived projects and deleted tasks excluded');

  stage = 'employee project isolation';

  const restricted = success(
    await search(employeeSession, 'NEEDLE'),
    'globalSearch',
  );

  assert.deepEqual(ids(restricted.projects), [project.id]);
  assert.deepEqual(ids(restricted.tasks), [assigned.id]);
  assert.deepEqual(ids(restricted.members), [employee.id]);

  console.log('PASS: Employee search respects project membership');
  console.log('PASS: Search is case insensitive');

  stage = 'manager without project membership';

  const managerEmpty = success(
    await search(managerSession),
    'globalSearch',
  );

  assert.equal(managerEmpty.projects.items.length, 0);
  assert.equal(managerEmpty.tasks.items.length, 0);
  assert.equal(managerEmpty.members.items.length, 0);

  console.log('PASS: Manager cannot discover unauthorized projects');

  stage = 'manager membership grant';

  await addProjectMember(manager.id);

  const managerAllowed = success(
    await search(managerSession),
    'globalSearch',
  );

  assert.deepEqual(ids(managerAllowed.projects), [project.id]);
  assert.deepEqual(ids(managerAllowed.tasks), [assigned.id]);

  assert.ok(ids(managerAllowed.members).includes(employee.id));
  assert.ok(ids(managerAllowed.members).includes(manager.id));

  stage = 'manager membership revocation';

  await prisma.projectMember.delete({
    where: {
      projectId_userId: {
        projectId: project.id,
        userId: manager.id,
      },
    },
  });

  const revoked = success(
    await search(managerSession),
    'globalSearch',
  );

  assert.equal(revoked.projects.items.length, 0);
  assert.equal(revoked.tasks.items.length, 0);
  assert.equal(revoked.members.items.length, 0);

  console.log('PASS: Revoked membership immediately affects search');

  stage = 'cross-organization isolation';

  denied(await search(outsiderSession));

  const outsiderOwn = success(
    await search(
      outsiderSession,
      'needle',
      outsider.organizationId,
    ),
    'globalSearch',
  );

  assert.equal(outsiderOwn.projects.items.length, 0);
  assert.equal(outsiderOwn.tasks.items.length, 0);
  assert.equal(outsiderOwn.members.items.length, 0);

  console.log('PASS: Cross-organization resource discovery denied');

  stage = 'search pagination';

  const first = success(
    await search(
      ownerSession,
      'needle',
      organizationId,
      { limit: 1, offset: 0 },
    ),
    'globalSearch',
  );

  const second = success(
    await search(
      ownerSession,
      'needle',
      organizationId,
      { limit: 1, offset: 1 },
    ),
    'globalSearch',
  );

  assert.equal(first.projects.items.length, 1);
  assert.equal(first.projects.hasMore, true);
  assert.equal(second.projects.items.length, 1);
  assert.equal(second.projects.hasMore, false);

  assert.notEqual(
    first.projects.items[0].id,
    second.projects.items[0].id,
  );

  console.log('PASS: Bounded search pagination and stable ordering');

  stage = 'literal wildcard matching';

  const literal = await createTask('Progress 100% complete');

  await createTask('Progress 100X complete');

  const wildcard = success(
    await search(ownerSession, '100%'),
    'globalSearch',
  );

  assert.deepEqual(ids(wildcard.tasks), [literal.id]);

  console.log('PASS: SQL wildcard characters treated literally');

  stage = 'invalid search input validation';

  for (const term of [' ', 'a', 'a'.repeat(101), 'a\u0000b']) {
    denied(await search(ownerSession, term));
  }

  denied(await search(
    ownerSession,
    'needle',
    organizationId,
    { limit: 21 },
  ));

  denied(await search(
    ownerSession,
    'needle',
    organizationId,
    { offset: 1001 },
  ));

  console.log('PASS: Invalid search inputs and pagination rejected');


  stage = 'direct task destination authorization';

  const DIRECT_TASK = `
    query SearchDestinationTask($organizationId: ID!, $taskId: ID!) {
      task(organizationId: $organizationId, taskId: $taskId) {
        id organizationId projectId parentId title description
        status priority createdById assigneeId dueDate createdAt updatedAt
      }
    }
  `;

  async function openTask(session, taskId, orgId = organizationId) {
    return graphql(
      DIRECT_TASK,
      { organizationId: orgId, taskId },
      session.accessToken,
    );
  }

  const selectedTask = success(
    await openTask(employeeSession, assigned.id),
    'task',
  );

  assert.equal(selectedTask.id, assigned.id);
  assert.equal(selectedTask.organizationId, organizationId);
  assert.equal(selectedTask.projectId, project.id);

  denied(await openTask(employeeSession, hiddenTask.id));
  denied(await openTask(employeeSession, deleted.id));
  denied(await openTask(managerSession, assigned.id));
  denied(await openTask(outsiderSession, assigned.id));

  denied(await openTask(
    outsiderSession,
    assigned.id,
    outsider.organizationId,
  ));

  console.log('PASS: Direct task search destination authorization');
  console.log('PASS: Inaccessible and deleted task destinations denied');

  console.log('PASS: GLOBAL SEARCH END-TO-END RUNTIME');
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
