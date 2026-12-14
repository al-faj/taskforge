import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import { formatGraphQLError } from '../dist/common/graphql/format-error.js';
import { NestFactory, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { getQueueToken } from '@nestjs/bullmq';
import express from 'express';

import { PrismaModule } from '../dist/prisma/prisma.module.js';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { QueuesModule } from '../dist/queues/queues.module.js';
import { OutboxDispatcherService } from '../dist/outbox/outbox-dispatcher.service.js';
import { GqlThrottlerGuard } from '../dist/common/guards/gql-throttler.guard.js';
import { GitHubIntegrationModule } from '../dist/github-integration/github-integration.module.js';
import { GitHubWebhookWorkerModule } from '../dist/github-integration/github-webhook-worker.module.js';
import { GitHubWebhookRecoveryService } from '../dist/github-integration/github-webhook-recovery.service.js';

import {
  GITHUB_WEBHOOK_QUEUE,
  GitHubWebhookQueueService,
} from '../dist/github-integration/github-webhook-queue.service.js';

import {
  configureGitHubWebhookBodyParser,
} from '../dist/github-integration/github-webhook-http.js';

// Refuse to run against anything except the disposable QA environment.
assert.equal(process.env.TASKFORGE_GITHUB_QA_RUNTIME, 'true');

const database = new URL(process.env.DATABASE_URL);

assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.username, 'github_qa');
assert.equal(database.pathname, '/taskforge_github_service_qa');
assert.equal(
  process.env.DATABASE_URL,
  process.env.TASKFORGE_GITHUB_QA_DATABASE_URL,
);

assert.equal(process.env.REDIS_HOST, '127.0.0.1');
assert.equal(process.env.REDIS_TLS, 'false');
assert.match(process.env.REDIS_PASSWORD, /^[a-f0-9]{64}$/);
assert.match(process.env.REDIS_PORT, /^\d+$/);

const secret = randomBytes(32).toString('hex');

process.env.GITHUB_INTEGRATION_ENABLED = 'true';
process.env.GITHUB_WEBHOOK_ENABLED = 'true';
process.env.GITHUB_WEBHOOK_SECRET = secret;
process.env.GITHUB_WEBHOOK_ACTIVE_KEY_ID = 'qa-v1';
process.env.GITHUB_WEBHOOK_ENCRYPTION_KEYS = JSON.stringify([
  ['qa-v1', randomBytes(32).toString('base64')],
]);

class RuntimeQaModule {}

Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
    }),
    JwtModule.register({
      global: true,
      secret: randomBytes(32).toString('hex'),
    }),
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 60_000, limit: 100 },
    ]),
    GraphQLModule.forRoot({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      introspection: false,
      context: ({ req, res }) => ({ req, res }),
      formatError: (formatted, error) =>
        formatGraphQLError(formatted, error, true),
    }),
    PrismaModule,
    QueuesModule,
    GitHubIntegrationModule,
    GitHubWebhookWorkerModule,
  ],
  providers: [
    OutboxDispatcherService,
    GitHubWebhookRecoveryService,
    { provide: APP_GUARD, useClass: GqlThrottlerGuard },
  ],
})(RuntimeQaModule);

let app;

async function waitFor(check, description) {
  const deadline = Date.now() + 20_000;

  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }

  throw new Error(`Verification timed out: ${description}`);
}

try {
  app = await NestFactory.create(RuntimeQaModule, {
    bodyParser: false,
    abortOnError: false,
    logger: false,
  });

  configureGitHubWebhookBodyParser(app);
  app.use(express.json({ limit: '1mb' }));

  await app.listen(0, '127.0.0.1');

  const origin = await app.getUrl();

  const prisma = app.get(PrismaService);
  const queueService = app.get(GitHubWebhookQueueService);
  const queue = app.get(getQueueToken(GITHUB_WEBHOOK_QUEUE));
  const outbox = app.get(OutboxDispatcherService);
  const recovery = app.get(GitHubWebhookRecoveryService);

  await queue.waitUntilReady();

  console.log('PASS: Actual NestJS module dependency injection');
  console.log('PASS: Actual Redis queue connection');

  let sequence = 90000;

  async function fixture() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic Runtime QA',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'synthetic-only',
      },
    });

    const organization = await prisma.organization.create({
      data: {
        name: 'Synthetic Runtime Organization',
        slug: `qa-${randomUUID()}`,
      },
    });

    await prisma.organizationMember.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: 'ADMIN',
      },
    });

    const installation = await prisma.gitHubInstallation.create({
      data: {
        organizationId: organization.id,
        githubInstallationId: String(++sequence),
        githubAppId: '2001',
        githubAccountId: '3001',
        accountLogin: 'synthetic-account',
        accountType: 'USER',
        repositorySelection: 'SELECTED',
        permissions: {
          contents: 'read',
          members: 'read',
          metadata: 'read',
          pull_requests: 'read',
        },
        connectedByUserId: user.id,
        lastVerifiedAt: new Date(),
      },
    });

    const repository = await prisma.gitHubRepository.create({
      data: {
        organizationId: organization.id,
        installationId: installation.id,
        githubRepositoryId: String(++sequence),
        ownerLogin: 'synthetic-account',
        name: 'synthetic-repository',
        isPrivate: true,
      },
    });

    const project = await prisma.project.create({
      data: {
        organizationId: organization.id,
        createdById: user.id,
        name: 'Synthetic Runtime Project',
      },
    });

    await prisma.gitHubProjectRepository.create({
      data: {
        organizationId: organization.id,
        projectId: project.id,
        repositoryId: repository.id,
        connectedByUserId: user.id,
      },
    });

    const raw = JSON.stringify({
      action: 'deleted',
      installation: {
        id: Number(installation.githubInstallationId),
        app_id: Number(installation.githubAppId),
        account: {
          id: Number(installation.githubAccountId),
        },
      },
    });

    const deliveryId = randomUUID();

    const signature =
      'sha256=' + createHmac('sha256', secret)
        .update(raw)
        .digest('hex');

    async function send(
      suppliedSignature = signature,
      suppliedDeliveryId = deliveryId,
    ) {
      const response = await fetch(origin + '/github/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'installation',
          'x-github-delivery': suppliedDeliveryId,
          'x-hub-signature-256': suppliedSignature,
        },
        body: raw,
      });

      await response.text();

      return response.status;
    }

    const readDelivery = () =>
      prisma.gitHubWebhookDelivery.findUnique({
        where: { githubDeliveryId: deliveryId },
      });

    return {
      organization,
      installation,
      repository,
      project,
      deliveryId,
      send,
      readDelivery,
    };
  }

  async function verifyRevocation(fixture) {
    const installation =
      await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: fixture.installation.id },
      });

    const repository =
      await prisma.gitHubRepository.findUniqueOrThrow({
        where: { id: fixture.repository.id },
      });

    assert.equal(installation.status, 'DISCONNECTED');
    assert.equal(repository.status, 'DISCONNECTED');

    assert.equal(await prisma.gitHubProjectRepository.count({
      where: {
        organizationId: fixture.organization.id,
        projectId: fixture.project.id,
      },
    }), 0);
  }

  // Test 1: Real signed HTTP request through the full processing pipeline.

  // Exercise actual HTTP GraphQL requests with real JWT verification.
  const graphqlFixture = await fixture();
  const foreignFixture = await fixture();
  const jwtService = app.get(JwtService);

  const ownerToken = await jwtService.signAsync({
    sub: graphqlFixture.project.createdById,
  });

  const foreignToken = await jwtService.signAsync({
    sub: foreignFixture.project.createdById,
  });

  async function queryAnalytics(token, organizationId, projectId) {
    const response = await fetch(origin + '/graphql', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({
        query: `
          query Analytics($organizationId: ID!, $projectId: ID!) {
            githubProjectAnalytics(
              organizationId: $organizationId
              projectId: $projectId
            ) {
              availability
              linkedRepositories
              verifiedRepositories
              items { taskId commits mergedPullRequests }
            }
          }
        `,
        variables: { organizationId, projectId },
      }),
    });

    return response.json();
  }

  const allowed = await queryAnalytics(
    ownerToken,
    graphqlFixture.organization.id,
    graphqlFixture.project.id,
  );

  assert.equal(allowed.errors, undefined);
  assert.equal(
    allowed.data.githubProjectAnalytics.availability,
    'AVAILABLE',
  );

  assert.equal(
    allowed.data.githubProjectAnalytics.linkedRepositories,
    1,
  );

  console.log('PASS: Authorized admin GraphQL HTTP analytics');

  const anonymous = await queryAnalytics(
    null,
    graphqlFixture.organization.id,
    graphqlFixture.project.id,
  );

  assert.ok(anonymous.errors?.length);
  assert.equal(
    anonymous.errors[0].extensions.code,
    'UNAUTHENTICATED',
  );

  console.log('PASS: Anonymous GraphQL access rejected');

  const invalid = await queryAnalytics(
    'synthetic-invalid-token',
    graphqlFixture.organization.id,
    graphqlFixture.project.id,
  );

  assert.ok(invalid.errors?.length);
  assert.equal(
    invalid.errors[0].extensions.code,
    'UNAUTHENTICATED',
  );

  console.log('PASS: Invalid JWT rejected');

  const forbidden = await queryAnalytics(
    foreignToken,
    graphqlFixture.organization.id,
    graphqlFixture.project.id,
  );

  assert.ok(forbidden.errors?.length);
  assert.equal(
    forbidden.errors[0].extensions.code,
    'FORBIDDEN',
  );

  assert.equal(
    forbidden.data?.githubProjectAnalytics ?? null,
    null,
  );

  console.log('PASS: Cross-tenant GraphQL analytics rejected');

  const mismatched = await queryAnalytics(
    ownerToken,
    graphqlFixture.organization.id,
    foreignFixture.project.id,
  );

  assert.ok(mismatched.errors?.length);
  assert.equal(
    mismatched.errors[0].extensions.code,
    'FORBIDDEN',
  );

  console.log('PASS: Cross-tenant project substitution rejected');

  await prisma.organizationMember.updateMany({
    where: {
      organizationId: graphqlFixture.organization.id,
      userId: graphqlFixture.project.createdById,
    },
    data: { role: 'EMPLOYEE' },
  });

  const demoted = await queryAnalytics(
    ownerToken,
    graphqlFixture.organization.id,
    graphqlFixture.project.id,
  );

  assert.ok(demoted.errors?.length);
  assert.equal(
    demoted.errors[0].extensions.code,
    'FORBIDDEN',
  );

  console.log('PASS: Existing JWT cannot bypass role revocation');

  const first = await fixture();

  assert.equal(
    await first.send('sha256=' + '0'.repeat(64)),
    401,
  );

  assert.equal(await first.readDelivery(), null);

  console.log('PASS: Invalid signatures cannot create database deliveries');

  assert.equal(await first.send(), 202);

  const delivery = await first.readDelivery();

  assert.ok(delivery);
  assert.ok(delivery.encryptedPayload);
  assert.equal(delivery.encryptionKeyId, 'qa-v1');

  const input = {
    deliveryId: delivery.id,
    organizationId: first.organization.id,
  };

  const jobId = `github-webhook-${delivery.id}`;

  await waitFor(async () => {
    const stored = await first.readDelivery();
    const job = await queue.getJob(jobId);

    return (
      stored?.status === 'PROCESSED' &&
      job &&
      await job.getState() === 'completed'
    );
  }, 'signed HTTP webhook processing');

  await verifyRevocation(first);

  const published = await prisma.outboxEvent.findFirstOrThrow({
    where: {
      eventType: 'GITHUB_WEBHOOK_RECEIVED',
      payload: {
        path: ['deliveryId'],
        equals: delivery.id,
      },
    },
  });

  assert.ok(published.publishedAt);

  const completedJob = await queue.getJob(jobId);

  assert.deepEqual(completedJob.data, input);

  console.log('PASS: HTTP -> PostgreSQL -> Outbox -> BullMQ -> Worker');
  console.log('PASS: Lifecycle revocation committed successfully');
  console.log('PASS: Redis job contains identifiers only');

  // Test 2: Real completed-job retry must not repeat domain effects.
  assert.equal(await queueService.recover(input), true);

  await waitFor(async () => {
    const job = await queue.getJob(jobId);
    return job && await job.getState() === 'completed';
  }, 'completed queue job retry');

  assert.equal((await first.readDelivery()).attempts, 1);

  console.log('PASS: Retried completed job does not repeat domain effects');

  // Test 3: Duplicate HTTP delivery must not create another job.
  assert.equal(await first.send(), 202);

  assert.equal(await prisma.gitHubWebhookDelivery.count({
    where: {
      installationId: first.installation.id,
    },
  }), 1);

  console.log('PASS: Duplicate HTTP delivery remains idempotent');

  // Test 4: Simulate an abandoned database delivery with no Redis job.
  // Stop the outbox poller to make this test deterministic.
  // Process a contribution through the actual registered worker.
  const contributionFixture = await fixture();

  const task = await prisma.task.create({
    data: {
      organizationId: contributionFixture.organization.id,
      projectId: contributionFixture.project.id,
      createdById: contributionFixture.project.createdById,
      title: 'Synthetic GitHub contribution task',
    },
  });

  const push = JSON.stringify({
    installation: {
      id: Number(contributionFixture.installation.githubInstallationId),
    },
    repository: {
      id: Number(contributionFixture.repository.githubRepositoryId),
    },
    ref: 'refs/heads/main',
    before: '0'.repeat(40),
    after: 'a'.repeat(40),
    deleted: false,
    commits: [{
      id: 'a'.repeat(40),
      timestamp: new Date().toISOString(),
      message: '[task:' + task.id + ']',
    }],
  });

  const pushResponse = await fetch(origin + '/github/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256':
        'sha256=' + createHmac('sha256', secret)
          .update(push)
          .digest('hex'),
    },
    body: push,
  });

  await pushResponse.text();
  assert.equal(pushResponse.status, 202);

  await waitFor(async () => {
    return await prisma.gitHubTaskContribution.count({
      where: {
        taskId: task.id,
        organizationId: task.organizationId,
        repositoryId: contributionFixture.repository.id,
      },
    }) === 1;
  }, 'actual commit contribution processing');

  assert.equal((await prisma.task.findUniqueOrThrow({
    where: { id: task.id },
  })).status, 'TODO');

  console.log('PASS: Actual Redis worker records commit evidence');
  console.log('PASS: Contribution evidence preserves task status');

  await outbox.onModuleDestroy();

  const second = await fixture();

  assert.equal(await second.send(), 202);

  const abandoned = await second.readDelivery();

  assert.ok(abandoned);
  assert.equal(abandoned.status, 'PENDING');

  // Replay the exact signed payload with another delivery ID.
  assert.equal(await second.send(undefined, randomUUID()), 202);

  assert.equal(await prisma.gitHubWebhookDelivery.count({
    where: {
      installationId: second.installation.id,
    },
  }), 1);

  console.log('PASS: Payload replay with modified delivery ID deduplicated');

  // A delivery ID cannot be reused by another tenant.
  const third = await fixture();

  assert.equal(
    await third.send(undefined, second.deliveryId),
    409,
  );

  assert.equal(await prisma.gitHubWebhookDelivery.count({
    where: {
      installationId: third.installation.id,
    },
  }), 0);

  console.log('PASS: Cross-tenant delivery ID conflict rejected');

  const secondJobId = `github-webhook-${abandoned.id}`;

  assert.ok(!(await queue.getJob(secondJobId)));

  // Simulate a previously published job that was lost from Redis.
  await prisma.outboxEvent.updateMany({
    where: {
      eventType: 'GITHUB_WEBHOOK_RECEIVED',
      payload: {
        path: ['deliveryId'],
        equals: abandoned.id,
      },
    },
    data: {
      publishedAt: new Date(),
    },
  });

  await prisma.gitHubWebhookDelivery.update({
    where: { id: abandoned.id },
    data: {
      updatedAt: new Date(Date.now() - 120_000),
    },
  });

  const recovered = await recovery.runOnce();

  assert.ok(recovered.recovered >= 1);

  await waitFor(async () => {
    const stored = await second.readDelivery();
    const job = await queue.getJob(secondJobId);

    return (
      stored?.status === 'PROCESSED' &&
      job &&
      await job.getState() === 'completed'
    );
  }, 'missing Redis job recovery');

  await verifyRevocation(second);

  console.log('PASS: Missing Redis job recovered from PostgreSQL');

  // Force a real BullMQ job failure, then recover from PostgreSQL.
  const fourth = await fixture();

  assert.equal(await fourth.send(), 202);

  const failedDelivery = await fourth.readDelivery();

  assert.ok(failedDelivery);

  const failedInput = {
    deliveryId: failedDelivery.id,
    organizationId: fourth.organization.id,
  };

  const failedJobId = `github-webhook-${failedDelivery.id}`;

  await prisma.gitHubWebhookDelivery.update({
    where: { id: failedDelivery.id },
    data: {
      nextAttemptAt: new Date(Date.now() + 60_000),
    },
  });

  await queue.add('process-delivery', failedInput, {
    jobId: failedJobId,
    attempts: 1,
  });

  await waitFor(async () => {
    const job = await queue.getJob(failedJobId);
    return job && await job.getState() === 'failed';
  }, 'actual BullMQ job failure');

  assert.equal(
    (await fourth.readDelivery()).status,
    'PENDING',
  );

  assert.equal(
    (await fourth.readDelivery()).attempts,
    0,
  );

  await prisma.gitHubWebhookDelivery.update({
    where: { id: failedDelivery.id },
    data: {
      nextAttemptAt: new Date(0),
      updatedAt: new Date(Date.now() - 120_000),
    },
  });

  const retryResult = await recovery.runOnce();

  assert.ok(retryResult.recovered >= 1);

  await waitFor(async () => {
    const stored = await fourth.readDelivery();
    const job = await queue.getJob(failedJobId);

    return (
      stored?.status === 'PROCESSED' &&
      job &&
      await job.getState() === 'completed'
    );
  }, 'failed BullMQ job recovery');

  await verifyRevocation(fourth);

  console.log('PASS: Actual failed BullMQ job recovered');

  // Verify disabled ingress without disabling database maintenance.
  const disabled = await fixture();

  process.env.GITHUB_WEBHOOK_ENABLED = 'false';

  try {
    assert.equal(await disabled.send(), 404);
    assert.equal(await disabled.readDelivery(), null);
  } finally {
    process.env.GITHUB_WEBHOOK_ENABLED = 'true';
  }

  console.log('PASS: Disabled webhook cannot create deliveries');

  console.log('PASS: Real GitHub webhook runtime pipeline');
} finally {
  await app?.close();
}
