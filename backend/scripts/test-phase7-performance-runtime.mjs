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


  stage = 'synthetic GraphQL performance benchmark';

  const LIST_TASKS = `
    query PerformanceTasks(
      $organizationId: ID!,
      $projectId: ID!,
      $filters: TaskQueryInput
    ) {
      searchProjectTasks(
        organizationId: $organizationId,
        projectId: $projectId,
        filters: $filters
      ) {
        tasks { id title status priority }
        totalCount
        hasNextPage
        limit
        offset
      }
    }
  `;

  async function measure(name, operation) {
    for (let i = 0; i < 2; i++) {
      await operation();
    }

    const samples = [];

    for (let i = 0; i < 6; i++) {
      const started = performance.now();

      await operation();

      samples.push(performance.now() - started);
    }

    samples.sort((a,b) => a-b);

    const median = (samples[2]+samples[3])/2;

    console.log(JSON.stringify({
      operation: name,
      measuredRuns: samples.length,
      medianMs: Number(median.toFixed(2)),
      minMs: Number(samples[0].toFixed(2)),
      maxMs: Number(samples.at(-1).toFixed(2)),
    }));
  }

  let seeded = 0;

  const initialCount = await prisma.task.count({
    where: {
      organizationId,
      projectId: project.id,
      deletedAt: null,
    },
  });

  for (const size of [100, 500, 2000]) {
    stage = `synthetic project with ${size} additional tasks`;

    const batch = Array.from({
      length: size-seeded,
    }, (_, position) => {
      const i = seeded+position;

      return {
        organizationId,
        projectId: project.id,
        createdById: owner.user.id,
        title: i % 5 === 0
          ? `Phase Seven Match ${i}`
          : `Phase Seven Other ${i}`,
        status: 'TODO',
        priority: 'MEDIUM',
      };
    });

    await prisma.task.createMany({ data: batch });

    seeded = size;

    const expectedCount = initialCount+seeded;

    console.log(
      `===== PROJECT SIZE: ${expectedCount} TASKS =====`,
    );

    await measure('kanban-page-50', async () => {
      const page = success(
        await graphql(
          LIST_TASKS,
          {
            organizationId,
            projectId: project.id,
            filters: {
              limit: 50,
              offset: 0,
              sortBy: 'CREATED_AT',
              sortDirection: 'DESC',
            },
          },
          ownerSession.accessToken,
        ),
        'searchProjectTasks',
      );

      assert.equal(page.tasks.length, 50);
      assert.equal(page.totalCount, expectedCount);
      assert.equal(page.hasNextPage, true);
    });

    await measure('global-search-page-10', async () => {
      const result = success(
        await search(
          ownerSession,
          'Phase Seven Match',
          organizationId,
          { limit: 10, offset: 0 },
        ),
        'globalSearch',
      );

      assert.equal(result.organizationId, organizationId);
      assert.equal(result.tasks.items.length, 10);
      assert.equal(result.tasks.hasMore, true);

      assert.ok(result.tasks.items.every(
        item => item.projectId === project.id &&
          item.label.startsWith('Phase Seven Match'),
      ));
    });
  }

  console.log('PASS: SYNTHETIC GRAPHQL PERFORMANCE BASELINE');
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
