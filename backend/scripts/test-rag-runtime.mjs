import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const databaseUrl = process.env.TASKFORGE_RAG_QA_DATABASE_URL;
const redisPort = process.env.TASKFORGE_RAG_QA_REDIS_PORT;
const redisPassword = process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;
const key = process.env.TASKFORGE_RAG_LIVE_KEY;

const db = new URL(databaseUrl);

assert.equal(db.protocol, 'postgresql:');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.username, 'rag_qa');
assert.equal(db.pathname, '/taskforge_rag_qa');
assert.ok(db.port);
assert.equal(process.env.DATABASE_URL, databaseUrl);
assert.match(redisPassword, /^[a-f0-9]{48}$/);
assert.ok(Number(redisPort) > 0 && Number(redisPort) <= 65535);
assert.match(key, /^[A-Za-z0-9._-]{20,256}$/);

// Prevent loading existing application credentials or .env files.
for (const name of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'LANG', 'TZ'].includes(name)) {
    delete process.env[name];
  }
}

const secret = randomBytes(48).toString('hex');

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: databaseUrl,
  JWT_ACCESS_SECRET: secret,
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: redisPort,
  REDIS_PASSWORD: redisPassword,
  REDIS_TLS: 'false',
  AI_PLANNER_PROVIDER: 'disabled',
  GITHUB_INTEGRATION_ENABLED: 'false',
  GITHUB_WEBHOOK_ENABLED: 'false',
  AI_ASSISTANT_ENABLED: 'true',
  AI_ASSISTANT_GEMINI_API_KEY: key,
});

const originalDirectory = process.cwd();
const isolatedDirectory = mkdtempSync(join(tmpdir(), 'rag-runtime-'));

process.chdir(isolatedDirectory);

let app;
let worker;
let stage = 'runtime imports';

try {
  await import('reflect-metadata');

  const { NestFactory } = await import('@nestjs/core');
  const { JwtService } = await import('@nestjs/jwt');

  const { AppModule } =
    await import('../dist/app.module.js');

  const { QueuesWorkerModule } =
    await import('../dist/queues/queues-worker.module.js');

  const { PrismaService } =
    await import('../dist/prisma/prisma.service.js');

  const { SafeValidationPipe } =
    await import('../dist/common/graphql/safe-validation.js');

  stage = 'API bootstrap';

  app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });

  app.useGlobalPipes(new SafeValidationPipe({
    whitelist: true,
  }));

  await app.listen(0, '127.0.0.1');

  const endpoint = `${await app.getUrl()}/graphql`;

  console.log('PASS: Actual NestJS GraphQL API started');

  stage = 'worker bootstrap';

  worker = await NestFactory.createApplicationContext(
    QueuesWorkerModule,
    {
      logger: ['error', 'warn'],
      abortOnError: false,
    },
  );

  console.log('PASS: Actual NestJS background worker started');

  const prisma = app.get(PrismaService);
  const jwt = new JwtService({ secret });

  stage = 'synthetic fixtures';

  async function fixture() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic RAG User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'synthetic-only',
      },
    });

    const organization = await prisma.organization.create({
      data: {
        name: 'Synthetic Organization',
        slug: `rag-${randomUUID()}`,
      },
    });

    await prisma.organizationMember.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: 'ADMIN',
      },
    });

    const project = await prisma.project.create({
      data: {
        organizationId: organization.id,
        createdById: user.id,
        name: 'Synthetic E-commerce Project',
      },
    });

    const task = await prisma.task.create({
      data: {
        organizationId: organization.id,
        projectId: project.id,
        createdById: user.id,
        title: 'Implement product catalog search',
        description:
          'The catalog search API must support product name filtering.',
        priority: 'HIGH',
        dueDate: new Date('2020-01-01T00:00:00Z'),
      },
    });

    return {
      user,
      organization,
      project,
      task,
      token: jwt.sign(
        { sub: user.id },
        { algorithm: 'HS256', expiresIn: 600 },
      ),
    };
  }

  const a = await fixture();
  const b = await fixture();

  const scope = {
    organizationId: a.organization.id,
    projectId: a.project.id,
  };

  async function graphql(query, variables, token = a.token) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(90000),
    });

    return response.json();
  }

  function success(result, field) {
    assert.ok(!result.errors?.length, `${field} failed`);
    assert.ok(result.data?.[field] != null, `${field} missing`);
    return result.data[field];
  }

  function denied(result) {
    assert.ok(result.errors?.length, 'Expected GraphQL denial');
  }

  const statusQuery = `
    query($organizationId: ID!, $projectId: ID!) {
      aiAssistantStatus(
        organizationId: $organizationId
        projectId: $projectId
      ) {
        enabled canManageConsent canIndex
      }
    }
  `;

  stage = 'authentication and tenant isolation';

  denied(await graphql(statusQuery, scope, null));
  denied(await graphql(statusQuery, scope, b.token));

  const initial = success(
    await graphql(statusQuery, scope),
    'aiAssistantStatus',
  );

  assert.equal(initial.enabled, false);
  assert.equal(initial.canManageConsent, true);

  console.log('PASS: GraphQL authentication and tenant isolation');

  const consentMutation = `
    mutation(
      $organizationId: ID!
      $projectId: ID!
      $enabled: Boolean!
      $privacyAcknowledged: Boolean!
    ) {
      setAiAssistantConsent(
        organizationId: $organizationId
        projectId: $projectId
        enabled: $enabled
        privacyAcknowledged: $privacyAcknowledged
      )
    }
  `;

  stage = 'project privacy consent';

  denied(await graphql(consentMutation, {
    ...scope,
    enabled: true,
    privacyAcknowledged: false,
  }));

  assert.equal(success(
    await graphql(consentMutation, {
      ...scope,
      enabled: true,
      privacyAcknowledged: true,
    }),
    'setAiAssistantConsent',
  ), true);

  console.log('PASS: Explicit project privacy authorization');

  const tasksQuery = `
    query($organizationId: ID!, $projectId: ID!) {
      aiAssistantTasks(
        organizationId: $organizationId
        projectId: $projectId
      ) {
        items { id title }
        hasMore
        nextCursor
      }
    }
  `;

  const tasks = success(
    await graphql(tasksQuery, scope),
    'aiAssistantTasks',
  );

  assert.deepEqual(
    tasks.items.map(task => task.id),
    [a.task.id],
  );

  console.log('PASS: Scoped GraphQL task listing');

  stage = 'background indexing';

  const batchMutation = `
    mutation($organizationId: ID!, $projectId: ID!) {
      requestAiAssistantProjectIndex(
        organizationId: $organizationId
        projectId: $projectId
        privacyAcknowledged: true
      ) {
        jobs { jobId taskId state }
        paused
        hasMore
      }
    }
  `;

  const batch = success(
    await graphql(batchMutation, scope),
    'requestAiAssistantProjectIndex',
  );

  assert.equal(batch.paused, false);
  assert.equal(batch.jobs.length, 1);
  assert.equal(batch.jobs[0].taskId, a.task.id);

  const jobId = batch.jobs[0].jobId;

  const jobQuery = `
    query(
      $organizationId: ID!
      $projectId: ID!
      $jobId: ID!
    ) {
      aiAssistantIndexStatus(
        organizationId: $organizationId
        projectId: $projectId
        jobId: $jobId
      ) {
        jobId taskId state
      }
    }
  `;

  let completed = false;

  for (let i = 0; i < 45; i++) {
    const job = success(
      await graphql(jobQuery, { ...scope, jobId }),
      'aiAssistantIndexStatus',
    );

    if (job.state === 'failed') {
      throw new Error('Background indexing failed');
    }

    if (job.state === 'completed') {
      completed = true;
      break;
    }

    await sleep(1000);
  }

  assert.ok(completed, 'Indexing did not complete');

  const vectors = await prisma.$queryRaw`
    SELECT COUNT(*) AS count
    FROM "AiAssistantTaskEmbedding"
    WHERE "taskId" = ${a.task.id}
      AND "organizationId" = ${a.organization.id}
      AND "projectId" = ${a.project.id}
  `;

  assert.ok(vectors[0].count > 0n);

  console.log('PASS: Real Gemini embeddings through BullMQ worker');
  console.log('PASS: Actual vectors persisted in PostgreSQL');

  stage = 'live Gemini question answering';

  const askMutation = `
    mutation(
      $organizationId: ID!
      $projectId: ID!
      $question: String!
      $privacyAcknowledged: Boolean!
    ) {
      askAiAssistant(
        organizationId: $organizationId
        projectId: $projectId
        question: $question
        privacyAcknowledged: $privacyAcknowledged
      ) {
        answer
        citedTaskIds
        retrievedChunks
        insufficientContext
        metrics {
          total
          completed
          overdue
          blocked
        }
      }
    }
  `;

  denied(await graphql(askMutation, {
    ...scope,
    question: 'What is overdue?',
    privacyAcknowledged: false,
  }));

  const answer = success(
    await graphql(askMutation, {
      ...scope,
      question:
        'Which catalog task is overdue? Describe it using the supplied task source and cite that source.',
      privacyAcknowledged: true,
    }),
    'askAiAssistant',
  );

  assert.ok(answer.answer.trim().length > 0);
  assert.equal(answer.metrics.total, 1);
  assert.equal(answer.metrics.overdue, 1);
  assert.equal(answer.metrics.completed, 0);
  assert.ok(answer.retrievedChunks > 0);

  assert.deepEqual(answer.citedTaskIds, [a.task.id]);

  console.log('PASS: Live Gemini answer generation');
  console.log('PASS: Verified numerical project statistics');
  console.log('PASS: Authorized source citation');

  stage = 'consent revocation';

  assert.equal(success(
    await graphql(consentMutation, {
      ...scope,
      enabled: false,
      privacyAcknowledged: false,
    }),
    'setAiAssistantConsent',
  ), true);

  const retained = await prisma.$queryRaw`
    SELECT COUNT(*) AS count
    FROM "AiAssistantTaskEmbedding"
    WHERE "organizationId" = ${a.organization.id}
      AND "projectId" = ${a.project.id}
  `;

  assert.equal(retained[0].count, 0n);

  denied(await graphql(askMutation, {
    ...scope,
    question: 'Show overdue tasks',
    privacyAcknowledged: true,
  }));

  console.log('PASS: Consent revocation and embedding removal');

  console.log('========================================');
  console.log('PASS: LIVE RAG END-TO-END RUNTIME');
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
