import { ConfigModule, ConfigService } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AiPlanningWorkerModule } from './ai-planning-worker.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { QueuesModule } from '../queues/queues.module.js';
import { OutboxDispatcherService } from '../outbox/outbox-dispatcher.service.js';
import {
  AiPlanningDraftStatus,
  AiPlanningJobAction,
  AiPlanningJobStatus,
  AiQuotaReservationStatus,
  AiUsageScope,
  AiPlanningVersionSource,
  Prisma,
  Role,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { AiPlanningJobsService } from './ai-planning-jobs.service.js';
import { AiPlanningProcessorService } from './ai-planning-processor.service.js';
import type { AiProviderResult } from './ai-planning-provider.js';
import { MockAiPlanningProvider } from './ai-planning-provider.js';
import { AiPlanningDispatchService } from './ai-planning-dispatch.service.js';
import { AI_N8N_MODEL, AI_SYNTHETIC_REQUIREMENT, pacificBucketStart } from './ai-planning.constants.js';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';
import { emptyPlannerDocument } from './planner-document.js';

const enabled = process.env.RUN_AI_PLANNING_LIFECYCLE_INTEGRATION === '1';

describe.skipIf(!enabled)('AI planner isolated PostgreSQL lifecycle integration', () => {
  const prisma = new PrismaService();
  const config = new ConfigService({
    AI_PLANNER_PROVIDER: 'mock',
    AI_PLANNER_GLOBAL_DAILY_LIMIT: '100',
  });
  const quota = new AiPlanningQuotaService(config);
  const jobs = new AiPlanningJobsService(prisma, config, quota);
  const createdOrganizations: string[] = [];
  const createdUsers: string[] = [];

  let safeDatabase = false;

  beforeAll(async () => {
    const expected = 'postgresql://qa_test:local_qa_only@127.0.0.1:55432/taskforge_phase5_test';
    if (
      process.env.DATABASE_URL !== expected ||
      process.env.DATABASE_URL_UNPOOLED !== expected
    ) {
      throw new Error('Unsafe AI lifecycle test database');
    }
    await prisma.$connect();
    safeDatabase = true;
  });

  afterAll(async () => {
    try {
      if (!safeDatabase) return;

      for (const organizationId of createdOrganizations) {
        await prisma.outboxEvent.deleteMany({
          where: {
            eventType: 'AI_PLANNING_JOB_REQUESTED',
            payload: { path: ['organizationId'], equals: organizationId },
          },
        });
        await prisma.project.deleteMany({ where: { organizationId } });
        await prisma.organizationMember.deleteMany({ where: { organizationId } });
        await prisma.organization.deleteMany({ where: { id: organizationId } });
      }

      await prisma.aiUsageBucket.deleteMany({
        where: {
          OR: [
            { scope: AiUsageScope.USER, scopeId: { in: createdUsers } },
            { scope: AiUsageScope.ORGANIZATION, scopeId: { in: createdOrganizations } },
          ],
        },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function fixture(requirements = 'Build a secure project plan') {
    const user = await prisma.user.create({
      data: {
        name: 'AI Lifecycle Admin',
        email: `ai-lifecycle-${randomUUID()}@example.test`,
        passwordHash: 'not-used',
      },
    });
    createdUsers.push(user.id);
    const organization = await prisma.organization.create({
      data: {
        name: 'AI Lifecycle Organization',
        slug: `ai-lifecycle-${randomUUID()}`,
        members: { create: { userId: user.id, role: Role.ADMIN } },
      },
    });
    createdOrganizations.push(organization.id);
    const project = await prisma.project.create({
      data: {
        organizationId: organization.id,
        name: 'AI Lifecycle Project',
        createdById: user.id,
      },
    });
    const draft = await prisma.aiPlanningDraft.create({
      data: {
        organizationId: organization.id,
        projectId: project.id,
        createdById: user.id,
        requirements,
        versions: {
          create: {
            version: 1,
            source: AiPlanningVersionSource.CREATED,
            document: emptyPlannerDocument(),
            createdById: user.id,
          },
        },
      },
    });
    return { user, organization, project, draft };
  }

  function requestInput(f: Awaited<ReturnType<typeof fixture>>, key: string) {
    return {
      organizationId: f.organization.id,
      draftId: f.draft.id,
      expectedVersion: 1,
      action: AiPlanningJobAction.GENERATE,
      idempotencyKey: key,
      privacyAcknowledged: true,
    };
  }

  it('rejects AI requests without explicit privacy acknowledgement', async () => {
    const f = await fixture();
    const input = requestInput(f, 'privacy-test');

    for (const action of Object.values(AiPlanningJobAction)) {
      for (const value of [false, undefined, null, 'true', 1]) {
        await expect(jobs.request(f.user.id, {
          ...input,
          action,
          ...(action === AiPlanningJobAction.GENERATE
            ? {}
            : { instruction: 'Refine project activities' }),
          privacyAcknowledged: value as boolean,
        })).rejects.toThrow(
          'AI planning privacy acknowledgement is required',
        );
      }
    }

    expect(await prisma.aiPlanningJob.count({
      where: { organizationId: f.organization.id },
    })).toBe(0);

    expect(await prisma.aiUsageBucket.count({
      where: {
        OR: [
          { scope: AiUsageScope.USER, scopeId: f.user.id },
          {
            scope: AiUsageScope.ORGANIZATION,
            scopeId: f.organization.id,
          },
        ],
      },
    })).toBe(0);

    const accepted = await jobs.request(f.user.id, input);

    expect(accepted.status).toBe(AiPlanningJobStatus.PENDING);

    await jobs.cancel(
      f.user.id,
      f.organization.id,
      accepted.id,
    );
  });

  it('atomically deduplicates requests and permits one active job across day boundaries', async () => {
    const f = await fixture();
    const first = await jobs.request(f.user.id, requestInput(f, 'same-request'));
    await expect(
      jobs.request(f.user.id, requestInput(f, 'same-request')),
    ).resolves.toMatchObject({ id: first.id });
    await expect(
      jobs.request(f.user.id, {
        ...requestInput(f, 'same-request'),
        action: AiPlanningJobAction.ADD,
        instruction: 'Add a stream',
      }),
    ).rejects.toThrow('different request');

    const concurrent = await fixture();
    const results = await Promise.allSettled([
      jobs.request(
        concurrent.user.id,
        requestInput(concurrent, 'concurrent-a'),
      ),
      jobs.request(
        concurrent.user.id,
        requestInput(concurrent, 'concurrent-b'),
      ),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    expect(await prisma.aiPlanningJob.count({
      where: {
        organizationId: concurrent.organization.id,
        status: { in: ['PENDING', 'QUEUED', 'RUNNING'] },
      },
    })).toBe(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.now() + 86_400_000));
      await expect(
        jobs.request(
          concurrent.user.id,
          requestInput(concurrent, 'next-day-active'),
        ),
      ).rejects.toThrow('active AI planning job');
    } finally {
      vi.useRealTimers();
    }

    await jobs.cancel(f.user.id, f.organization.id, first.id);

    const activeJob = await prisma.aiPlanningJob.findFirstOrThrow({
      where: {
        organizationId: concurrent.organization.id,
        status: { in: ['PENDING', 'QUEUED', 'RUNNING'] },
      },
    });

    await jobs.cancel(
      concurrent.user.id,
      concurrent.organization.id,
      activeJob.id,
    );
  });

  it('releases a pre-provider cancellation exactly once', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'cancel-before'));
    await jobs.cancel(f.user.id, f.organization.id, job.id);
    await jobs.cancel(f.user.id, f.organization.id, job.id);

    const stored = await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stored).toMatchObject({
      status: AiPlanningJobStatus.CANCELLED,
      reservationStatus: AiQuotaReservationStatus.RELEASED,
      providerAttemptedAt: null,
    });
    const buckets = await prisma.aiUsageBucket.findMany({
      where: {
        bucketStart: stored.quotaBucketStart,
        OR: [
          { scope: AiUsageScope.USER, scopeId: f.user.id },
          { scope: AiUsageScope.ORGANIZATION, scopeId: f.organization.id },
        ],
      },
    });
    expect(buckets).toHaveLength(2);
    expect(buckets.every(({ inFlight, reservedRequests, usedRequests }) =>
      inFlight === 0 && reservedRequests === 0 && usedRequests === 0
    )).toBe(true);
  });

  it('settles duplicate delivery once and persists only a new draft version', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'duplicate-delivery'));
    const provider = new MockAiPlanningProvider();
    const execute = vi.spyOn(provider, 'execute');
    const processor = new AiPlanningProcessorService(prisma, quota, provider);
    const payload = { jobId: job.id, organizationId: f.organization.id };

    await processor.process(payload);
    await processor.process(payload);

    expect(execute).toHaveBeenCalledOnce();
    expect(await prisma.aiPlanningDraftVersion.count({
      where: { draftId: f.draft.id },
    })).toBe(2);
    expect(await prisma.task.count({ where: { projectId: f.project.id } })).toBe(0);
  });

  it('retains only the latest twenty versions after AI generation', async () => {
    const f = await fixture();

    await prisma.$transaction(async (tx) => {
      await tx.aiPlanningDraftVersion.createMany({
        data: Array.from({ length: 19 }, (_, index) => ({
          draftId: f.draft.id,
          organizationId: f.organization.id,
          version: index + 2,
          source: AiPlanningVersionSource.MANUAL,
          document: emptyPlannerDocument(),
          createdById: f.user.id,
        })),
      });

      await tx.aiPlanningDraft.update({
        where: { id: f.draft.id },
        data: { currentVersion: 20 },
      });
    });

    const job = await jobs.request(f.user.id, {
      ...requestInput(f, 'version-retention'),
      expectedVersion: 20,
    });

    const processor = new AiPlanningProcessorService(
      prisma, quota, new MockAiPlanningProvider(),
    );

    await processor.process({
      jobId: job.id,
      organizationId: f.organization.id,
    });

    const versions = await prisma.aiPlanningDraftVersion.findMany({
      where: { draftId: f.draft.id },
      orderBy: { version: 'asc' },
    });

    expect(versions.map(({ version }) => version))
      .toEqual(Array.from({ length: 20 }, (_, index) => index + 2));
  });

  it('rejects a late result after a manual edit and preserves the manual version', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'stale-result'));
    let release!: (result: AiProviderResult) => void;
    let attempted!: () => void;
    const attemptedPromise = new Promise<void>((resolve) => { attempted = resolve; });
    const delayedProvider = {
      execute: vi.fn(() => {
        attempted();
        return new Promise<AiProviderResult>((resolve) => { release = resolve; });
      }),
    } as unknown as MockAiPlanningProvider;
    const processor = new AiPlanningProcessorService(prisma, quota, delayedProvider);
    const running = processor.process({ jobId: job.id, organizationId: f.organization.id });
    await attemptedPromise;

    const manual = {
      schemaVersion: 1 as const,
      tasks: [],
      dependencies: [],
    };
    await prisma.$transaction(async (tx) => {
      await tx.aiPlanningDraft.update({
        where: { id: f.draft.id },
        data: { currentVersion: 2 },
      });
      await tx.aiPlanningDraftVersion.create({
        data: {
          draftId: f.draft.id,
          organizationId: f.organization.id,
          version: 2,
          source: AiPlanningVersionSource.MANUAL,
          document: manual,
          createdById: f.user.id,
        },
      });
    });
    await processor.process({ jobId: job.id, organizationId: f.organization.id });
    expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({
        status: AiPlanningJobStatus.RUNNING,
        reservationStatus: AiQuotaReservationStatus.RESERVED,
      });

    release({ document: manual, model: 'test', inputTokens: 1, outputTokens: 1 });
    await running;

    expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: AiPlanningJobStatus.STALE, resultVersion: null });
    expect(await prisma.aiPlanningDraft.findUniqueOrThrow({ where: { id: f.draft.id } }))
      .toMatchObject({ currentVersion: 2, status: AiPlanningDraftStatus.DRAFT });
  });

  it('records cancellation during provider execution without releasing the charge', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'cancel-during'));
    let release!: (result: AiProviderResult) => void;
    let attempted!: () => void;
    const attemptedPromise = new Promise<void>((resolve) => { attempted = resolve; });
    const delayedProvider = {
      execute: vi.fn(() => {
        attempted();
        return new Promise<AiProviderResult>((resolve) => { release = resolve; });
      }),
    } as unknown as MockAiPlanningProvider;
    const processor = new AiPlanningProcessorService(prisma, quota, delayedProvider);
    const running = processor.process({ jobId: job.id, organizationId: f.organization.id });
    await attemptedPromise;

    const cancellation = await jobs.cancel(
      f.user.id,
      f.organization.id,
      job.id,
    );
    expect(cancellation).toMatchObject({
      status: AiPlanningJobStatus.RUNNING,
      reservationStatus: AiQuotaReservationStatus.RESERVED,
    });
    release({
      document: emptyPlannerDocument(),
      model: 'test',
      inputTokens: 1,
      outputTokens: 1,
    });
    await running;

    expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({
        status: AiPlanningJobStatus.CANCELLED,
        reservationStatus: AiQuotaReservationStatus.SETTLED,
      });
    expect(await prisma.aiPlanningDraftVersion.count({
      where: { draftId: f.draft.id },
    })).toBe(1);
  });

  it('conservatively settles an expired lease after a provider attempt without another call', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'crash-recovery'));
    await prisma.aiPlanningJob.update({
      where: { id: job.id },
      data: {
        status: AiPlanningJobStatus.RUNNING,
        startedAt: new Date(Date.now() - 120_000),
        leaseOwner: randomUUID(),
        leaseExpiresAt: new Date(Date.now() - 60_000),
        fencingToken: 1,
        providerAttemptedAt: new Date(Date.now() - 90_000),
      },
    });
    const provider = new MockAiPlanningProvider();
    const execute = vi.spyOn(provider, 'execute');
    const processor = new AiPlanningProcessorService(prisma, quota, provider);

    await processor.recoverExpired(job.id, f.organization.id);

    expect(execute).not.toHaveBeenCalled();
    expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({
        status: AiPlanningJobStatus.FAILED,
        errorCode: 'PROVIDER_OUTCOME_UNCERTAIN',
        reservationStatus: AiQuotaReservationStatus.SETTLED,
      });
  });

  it('blocks provider execution when project access changes after claim', async () => {
    const f = await fixture();
    const job = await jobs.request(
      f.user.id,
      requestInput(f, 'authorization-race'),
    );

    const provider = new MockAiPlanningProvider();
    const execute = vi.spyOn(provider, 'execute');
    const processor = new AiPlanningProcessorService(prisma, quota, provider);

    const internal = processor as unknown as {
      markProviderAttempt: (claim: unknown) => Promise<boolean>;
    };

    const original = internal.markProviderAttempt.bind(internal);

    vi.spyOn(internal, 'markProviderAttempt')
      .mockImplementationOnce(async (claim) => {
        await prisma.project.update({
          where: { id: f.project.id },
          data: { status: 'ARCHIVED' },
        });

        return original(claim);
      });

    await processor.process({
      jobId: job.id,
      organizationId: f.organization.id,
    });

    expect(execute).not.toHaveBeenCalled();

    expect(await prisma.aiPlanningJob.findUniqueOrThrow({
      where: { id: job.id },
    })).toMatchObject({
      status: AiPlanningJobStatus.STALE,
      reservationStatus: AiQuotaReservationStatus.RELEASED,
      providerAttemptedAt: null,
    });
  });

  it.skipIf(process.env.RUN_AI_PLANNING_PIPELINE_INTEGRATION !== '1')(
    'processes a request through the real outbox and BullMQ worker',
    async () => {
      if (
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '56379' ||
        process.env.REDIS_TLS !== 'false' ||
        process.env.REDIS_PASSWORD ||
        process.env.REDIS_USERNAME ||
        process.env.AI_PLANNER_PROVIDER !== 'mock'
      ) {
        throw new Error('Unsafe AI pipeline test configuration');
      }

      const f = await fixture();
      const job = await jobs.request(
        f.user.id,
        requestInput(f, 'real-worker-pipeline'),
      );

      @Module({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
          }),
          PrismaModule,
          QueuesModule,
          AiPlanningWorkerModule,
        ],
        providers: [OutboxDispatcherService],
      })
      class PipelineTestModule {}

      const app = await NestFactory.createApplicationContext(
        PipelineTestModule,
        { logger: false, abortOnError: false },
      );

      try {
        const deadline = Date.now() + 20_000;

        while (Date.now() < deadline) {
          const stored = await prisma.aiPlanningJob.findUniqueOrThrow({
            where: { id: job.id },
          });

          const event = await prisma.outboxEvent.findFirst({
            where: {
              eventType: 'AI_PLANNING_JOB_REQUESTED',
              payload: { path: ['jobId'], equals: job.id },
            },
          });

          if (
            stored.status === AiPlanningJobStatus.SUCCEEDED &&
            event?.publishedAt
          ) {
            break;
          }

          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        const stored = await prisma.aiPlanningJob.findUniqueOrThrow({
          where: { id: job.id },
        });

        expect(stored).toMatchObject({
          status: AiPlanningJobStatus.SUCCEEDED,
          reservationStatus: AiQuotaReservationStatus.SETTLED,
          resultVersion: 2,
        });

        expect(stored.providerAttemptedAt).not.toBeNull();
        expect(stored.providerFinishedAt).not.toBeNull();

        const event = await prisma.outboxEvent.findFirstOrThrow({
          where: {
            eventType: 'AI_PLANNING_JOB_REQUESTED',
            payload: { path: ['jobId'], equals: job.id },
          },
        });

        expect(event.publishedAt).not.toBeNull();

        expect(await prisma.aiPlanningDraftVersion.count({
          where: { draftId: f.draft.id },
        })).toBe(2);

        expect(await prisma.task.count({
          where: { projectId: f.project.id },
        })).toBe(0);

        const buckets = await prisma.aiUsageBucket.findMany({
          where: {
            bucketStart: stored.quotaBucketStart,
            OR: [
              { scope: AiUsageScope.USER, scopeId: f.user.id },
              { scope: AiUsageScope.ORGANIZATION, scopeId: f.organization.id },
            ],
          },
        });

        expect(buckets).toHaveLength(2);
        expect(buckets.every((bucket) =>
          bucket.usedRequests === 1 &&
          bucket.reservedRequests === 0 &&
          bucket.inFlight === 0
        )).toBe(true);
      } finally {
        await app.close();
      }
    },
    30_000,
  );

  it('enforces the global quota across concurrent organizations', async () => {
    const f1 = await fixture();
    const f2 = await fixture();

    const bucketStart = new Date();
    bucketStart.setUTCHours(0, 0, 0, 0);

    const where = {
      scope_scopeId_bucketStart: {
        scope: AiUsageScope.GLOBAL,
        scopeId: 'global',
        bucketStart,
      },
    };

    const before = await prisma.aiUsageBucket.findUnique({ where });
    const used = before?.usedRequests ?? 0;
    const reserved = before?.reservedRequests ?? 0;
    const inFlight = before?.inFlight ?? 0;

    const limitedConfig = new ConfigService({
      AI_PLANNER_PROVIDER: 'mock',
      AI_PLANNER_GLOBAL_DAILY_LIMIT: String(used + reserved + 1),
    });

    const limitedQuota = new AiPlanningQuotaService(limitedConfig);
    const limitedJobs = new AiPlanningJobsService(
      prisma, limitedConfig, limitedQuota,
    );

    const fixtures = [f1, f2];

    try {
      const results = await Promise.allSettled(
        fixtures.map((f, index) =>
          limitedJobs.request(
            f.user.id,
            requestInput(f, `global-boundary-${index}`),
          ),
        ),
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

      const rejectedIndex = results.findIndex((r) => r.status === 'rejected');
      const rejected = fixtures[rejectedIndex]!;

      await expect(limitedJobs.request(
        rejected.user.id,
        requestInput(rejected, 'global-boundary-retry'),
      )).rejects.toThrow('global daily limit reached');

      expect(await prisma.aiUsageBucket.findUniqueOrThrow({ where }))
        .toMatchObject({
          usedRequests: used,
          reservedRequests: reserved + 1,
          inFlight: inFlight + 1,
        });
    } finally {
      for (const f of fixtures) {
        const active = await prisma.aiPlanningJob.findFirst({
          where: {
            organizationId: f.organization.id,
            status: { in: ['PENDING', 'QUEUED', 'RUNNING'] },
          },
        });

        if (active) {
          await limitedJobs.cancel(f.user.id, f.organization.id, active.id);
        }
      }
    }

    expect(await prisma.aiUsageBucket.findUniqueOrThrow({ where }))
      .toMatchObject({
        usedRequests: used,
        reservedRequests: reserved,
        inFlight,
      });
  });

  it('rejects job requests when the configured provider is not mock', async () => {
    const f = await fixture();

    for (const provider of ['disabled', 'n8n', 'unknown']) {
      const blockedConfig = new ConfigService({
        AI_PLANNER_PROVIDER: provider,
        NODE_ENV: 'production',
      });

      const blockedJobs = new AiPlanningJobsService(
        prisma, blockedConfig, quota,
      );

      await expect(blockedJobs.request(
        f.user.id,
        requestInput(f, `blocked-provider-${provider}`),
      )).rejects.toThrow('AI Project Planner is disabled');
    }

    expect(await prisma.aiPlanningJob.count({
      where: { organizationId: f.organization.id },
    })).toBe(0);
  });


  it('accepts fictional general-purpose jobs only with explicit local opt-in', async () => {
    const f = await fixture('Organize a fictional university conference');

    const disabledConfig = new ConfigService({
      AI_PLANNER_PROVIDER: 'n8n',
      AI_N8N_GENERAL_PLANNING: 'false',
      NODE_ENV: 'test',
      AI_PLANNER_GLOBAL_DAILY_LIMIT: '100',
    });

    const enabledConfig = new ConfigService({
      AI_PLANNER_PROVIDER: 'n8n',
      AI_N8N_GENERAL_PLANNING: 'true',
      NODE_ENV: 'test',
      AI_PLANNER_GLOBAL_DAILY_LIMIT: '100',
    });

    const disabledJobs = new AiPlanningJobsService(
      prisma, disabledConfig, quota,
    );

    const enabledJobs = new AiPlanningJobsService(
      prisma, enabledConfig, quota,
    );

    await expect(disabledJobs.request(
      f.user.id,
      requestInput(f, 'general-disabled'),
    )).rejects.toThrow('approved synthetic demonstration');

    expect(await prisma.aiPlanningJob.count({
      where: { organizationId: f.organization.id },
    })).toBe(0);

    const job = await enabledJobs.request(
      f.user.id,
      requestInput(f, 'general-enabled'),
    );

    try {
      expect(job.status).toBe(AiPlanningJobStatus.PENDING);

      expect(await prisma.aiPlanningJob.findUniqueOrThrow({
        where: { id: job.id },
      })).toMatchObject({
        provider: 'n8n',
        action: AiPlanningJobAction.GENERATE,
        baseVersion: 1,
      });

      expect(await prisma.task.count({
        where: { projectId: f.project.id },
      })).toBe(0);
    } finally {
      await enabledJobs.cancel(
        f.user.id,
        f.organization.id,
        job.id,
      );
    }
  });


  it('executes all general-purpose planning actions with durable dispatch and immutable versions', async () => {
    const f = await fixture(
      'Organize a fictional university research conference',
    );

    const generalConfig = new ConfigService({
      AI_PLANNER_PROVIDER: 'n8n',
      AI_N8N_GENERAL_PLANNING: 'true',
      NODE_ENV: 'test',
      AI_PLANNER_GLOBAL_DAILY_LIMIT: '100',
    });

    const generalJobs = new AiPlanningJobsService(
      prisma, generalConfig, quota,
    );

    const rateLimit = {
      reserve: vi.fn().mockResolvedValue({ allowed: true }),
    };

    const dispatch = new AiPlanningDispatchService(
      prisma, generalConfig, rateLimit as never,
    );

    const mock = new MockAiPlanningProvider();

    const createdJobIds: string[] = [];

    const actions = [
      AiPlanningJobAction.GENERATE,
      AiPlanningJobAction.ADD,
      AiPlanningJobAction.IMPROVE,
      AiPlanningJobAction.REGENERATE,
    ];

    const initialVersion = await prisma.aiPlanningDraftVersion.findUniqueOrThrow({
      where: {
        draftId_version: {
          draftId: f.draft.id,
          version: 1,
        },
      },
    });

    try {
      for (const [index, action] of actions.entries()) {
        const version = index + 1;

        const previousVersions = await prisma.aiPlanningDraftVersion.findMany({
          where: { draftId: f.draft.id },
          orderBy: { version: 'asc' },
        });

        const request = {
          ...requestInput(f, 'general-action-' + index),
          expectedVersion: version,
          action,
          ...(action === AiPlanningJobAction.GENERATE
            ? {}
            : { instruction: 'Refine fictional conference activities ' + index }),
        };

        let requesterId = f.user.id;

        if (action === AiPlanningJobAction.REGENERATE) {
          await expect(
            generalJobs.request(f.user.id, request),
          ).rejects.toThrow('AI planner user daily limit reached');

          console.log('PASS: Fourth daily request rejected by user quota.');

          const secondAdmin = await prisma.user.create({
            data: {
              name: 'AI Lifecycle Second Admin',
              email: `ai-lifecycle-${randomUUID()}@example.test`,
              passwordHash: 'not-used',
            },
          });

          createdUsers.push(secondAdmin.id);

          await prisma.organizationMember.create({
            data: {
              userId: secondAdmin.id,
              organizationId: f.organization.id,
              role: Role.ADMIN,
            },
          });

          requesterId = secondAdmin.id;
        }

        const job = await generalJobs.request(requesterId, request);

        createdJobIds.push(job.id);

        const nonce = job.id.replaceAll('-', '');

        const fakeProvider = {
          execute: vi.fn(async (
            input: Parameters<MockAiPlanningProvider['execute']>[0],
            signal: AbortSignal,
          ) => {
            expect(input.action).toBe(action);

            await expect(dispatch.authorize(nonce, {
              ...input,
              requirements: 'Unauthorized different requirements',
            })).rejects.toThrow('verification failed');

            expect(await prisma.aiProviderDispatch.findUnique({
              where: { jobId: job.id },
            })).toBeNull();

            await expect(
              dispatch.authorize(nonce, input),
            ).resolves.toBeGreaterThan(Date.now());

            await expect(
              dispatch.authorize(nonce, input),
            ).rejects.toThrow('verification failed');

            const result = await mock.execute(input, signal);

            return { ...result, model: AI_N8N_MODEL };
          }),
        };

        const processor = new AiPlanningProcessorService(
          prisma, quota, fakeProvider, generalConfig,
        );

        await processor.process({
          jobId: job.id,
          organizationId: f.organization.id,
        });

        expect(fakeProvider.execute).toHaveBeenCalledOnce();

        expect(await prisma.aiPlanningJob.findUniqueOrThrow({
          where: { id: job.id },
        })).toMatchObject({
          status: AiPlanningJobStatus.SUCCEEDED,
          reservationStatus: AiQuotaReservationStatus.SETTLED,
          baseVersion: version,
          resultVersion: version + 1,
        });

        expect(await prisma.aiPlanningDraft.findUniqueOrThrow({
          where: { id: f.draft.id },
        })).toMatchObject({
          currentVersion: version + 1,
          status: AiPlanningDraftStatus.DRAFT,
        });

        const versions = await prisma.aiPlanningDraftVersion.findMany({
          where: { draftId: f.draft.id },
          orderBy: { version: 'asc' },
        });

        expect(versions).toHaveLength(version + 1);
        expect(versions.slice(0, -1)).toEqual(previousVersions);

        expect(await prisma.aiProviderDispatch.findUnique({
          where: { jobId: job.id },
        })).not.toBeNull();

        expect(await prisma.task.count({
          where: { projectId: f.project.id },
        })).toBe(0);

        console.log('PASS: ' + action + ' persisted version ' + (version + 1));
      }

      expect(rateLimit.reserve).toHaveBeenCalledTimes(4);

      expect(await prisma.aiPlanningDraftVersion.findUniqueOrThrow({
        where: {
          draftId_version: {
            draftId: f.draft.id,
            version: 1,
          },
        },
      })).toEqual(initialVersion);

    } finally {
      for (const jobId of createdJobIds) {
        const persistedJob = await prisma.aiPlanningJob.findUniqueOrThrow({
          where: { id: jobId },
        });

        await generalJobs.cancel(
          persistedJob.requestedById,
          f.organization.id,
          jobId,
        );

        await prisma.aiProviderDispatch.deleteMany({
          where: { jobId },
        });
      }
    }
  });

  it('binds a local n8n dispatch to an authorized job and rejects durable replay', async () => {
    const f = await fixture(AI_SYNTHETIC_REQUIREMENT);
    const demoConfig = new ConfigService({
      AI_PLANNER_PROVIDER: 'n8n', NODE_ENV: 'test', AI_PLANNER_GLOBAL_DAILY_LIMIT: '100',
    });
    const demoJobs = new AiPlanningJobsService(prisma, demoConfig, quota);
    const rateLimit = { reserve: vi.fn().mockResolvedValue({ allowed: true }) };
    const dispatch = new AiPlanningDispatchService(prisma, demoConfig, rateLimit as never);
    const job = await demoJobs.request(f.user.id, requestInput(f, 'n8n-dispatch-ledger'));
    const nonce = job.id.replaceAll('-', '');
    const payload = {
      action: AiPlanningJobAction.GENERATE,
      requirements: AI_SYNTHETIC_REQUIREMENT,
      instruction: null,
      baseDocument: emptyPlannerDocument(),
    };
    try {
      await expect(dispatch.authorize(nonce, payload)).rejects.toThrow('verification failed');
      const fakeProvider = { execute: vi.fn(async () => {
        await expect(dispatch.authorize(nonce, {
          ...payload,
          requirements: 'Different unauthorized project requirements',
        })).rejects.toThrow('verification failed');

        await expect(dispatch.authorize(nonce, {
          ...payload,
          instruction: 'Unauthorized instruction',
        })).rejects.toThrow('verification failed');

        await expect(dispatch.authorize(nonce, {
          ...payload,
          action: AiPlanningJobAction.IMPROVE,
        })).rejects.toThrow('verification failed');

        await expect(dispatch.authorize(nonce, {
          ...payload,
          baseDocument: {
            schemaVersion: 1,
            tasks: [{
              ref: 'unexpected',
              title: 'Unauthorized task',
              description: null,
              priority: 'HIGH',
              dueDate: null,
              checklist: [],
              subtasks: [],
            }],
            dependencies: [],
          },
        })).rejects.toThrow('verification failed');

        expect(rateLimit.reserve).not.toHaveBeenCalled();

        expect(await prisma.aiProviderDispatch.findUnique({
          where: { jobId: job.id },
        })).toBeNull();

        const race = await Promise.allSettled([
          dispatch.authorize(nonce, payload),
          dispatch.authorize(nonce, payload),
        ]);
        const allowed = race.filter((item) => item.status === 'fulfilled');
        expect(allowed).toHaveLength(1);
        expect(race.filter((item) => item.status === 'rejected')).toHaveLength(1);
        expect(allowed[0]?.value).toBeGreaterThan(Date.now());
        const result = await new MockAiPlanningProvider().execute({
          action: AiPlanningJobAction.GENERATE, requirements: AI_SYNTHETIC_REQUIREMENT,
          instruction: null, baseDocument: emptyPlannerDocument(),
        }, new AbortController().signal);
        return { ...result, model: AI_N8N_MODEL };
      }) };
      const processor = new AiPlanningProcessorService(prisma, quota, fakeProvider, demoConfig);
      await processor.process({ jobId: job.id, organizationId: f.organization.id });
      await processor.process({ jobId: job.id, organizationId: f.organization.id });
      expect(fakeProvider.execute).toHaveBeenCalledOnce();
      expect(rateLimit.reserve).toHaveBeenCalledOnce();
      expect(await prisma.aiProviderDispatch.findUniqueOrThrow({ where: { jobId: job.id } }))
        .toMatchObject({ bucketStart: pacificBucketStart(), inputTokenBudget: 16_000 });
      expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
        .toMatchObject({ status: AiPlanningJobStatus.SUCCEEDED, reservationStatus: AiQuotaReservationStatus.SETTLED });
      expect(await prisma.task.count({ where: { projectId: f.project.id } })).toBe(0);
    } finally {
      await demoJobs.cancel(f.user.id, f.organization.id, job.id);
      // Only the explicitly isolated test fixture's durable record is cleaned up.
      await prisma.aiProviderDispatch.deleteMany({ where: { jobId: job.id } });
    }
  });

  it('enforces durable daily and rolling dispatch limits before Redis, and fails closed on Redis outage', async () => {
    const f = await fixture(AI_SYNTHETIC_REQUIREMENT);
    const demoConfig = new ConfigService({ AI_PLANNER_PROVIDER: 'n8n', NODE_ENV: 'test', AI_PLANNER_GLOBAL_DAILY_LIMIT: '100' });
    const demoJobs = new AiPlanningJobsService(prisma, demoConfig, quota);
    const job = await demoJobs.request(f.user.id, requestInput(f, 'n8n-durable-limits'));
    const nonce = job.id.replaceAll('-', '');
    const payload = {
      action: AiPlanningJobAction.GENERATE,
      requirements: AI_SYNTHETIC_REQUIREMENT,
      instruction: null,
      baseDocument: emptyPlannerDocument(),
    };
    const seedIds = Array.from({ length: 10 }, () => randomUUID());
    const rateLimit = { reserve: vi.fn().mockRejectedValue(new Error('Redis unavailable')) };
    const limited = new AiPlanningDispatchService(prisma, new ConfigService({ AI_PLANNER_PROVIDER: 'n8n', NODE_ENV: 'test', AI_PLANNER_GLOBAL_DAILY_LIMIT: '1' }), rateLimit as never);
    const dispatch = new AiPlanningDispatchService(prisma, demoConfig, rateLimit as never);
    try {
      await prisma.aiProviderDispatch.createMany({ data: seedIds.map((jobId) => ({
        jobId, dispatchedAt: new Date(), bucketStart: pacificBucketStart(), inputTokenBudget: 16_000,
      })) });
      const fakeProvider = { execute: vi.fn(async () => {
        await expect(limited.authorize(nonce, payload)).rejects.toThrow('verification failed');
        await expect(dispatch.authorize(nonce, payload)).rejects.toThrow('verification failed');
        expect(rateLimit.reserve).not.toHaveBeenCalled();
        await prisma.aiProviderDispatch.deleteMany({ where: { jobId: { in: seedIds } } });
        await expect(dispatch.authorize(nonce, payload)).rejects.toThrow('verification failed');
        expect(rateLimit.reserve).toHaveBeenCalledOnce();
        throw new Error('No authorized provider dispatch');
      }) };
      const processor = new AiPlanningProcessorService(prisma, quota, fakeProvider, demoConfig);
      await processor.process({ jobId: job.id, organizationId: f.organization.id });
      expect(rateLimit.reserve).toHaveBeenCalledOnce();
      expect(await prisma.aiProviderDispatch.findUnique({ where: { jobId: job.id } })).toBeNull();
      expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
        .toMatchObject({ status: AiPlanningJobStatus.FAILED, reservationStatus: AiQuotaReservationStatus.SETTLED });
    } finally {
      await demoJobs.cancel(f.user.id, f.organization.id, job.id);
      await prisma.aiProviderDispatch.deleteMany({ where: { jobId: { in: seedIds } } });
    }
  });

  it('blocks an existing mock job from real-provider execution', async () => {
    const f = await fixture();
    const job = await jobs.request(f.user.id, requestInput(f, 'provider-mode-mismatch'));
    const demoConfig = new ConfigService({ AI_PLANNER_PROVIDER: 'n8n', NODE_ENV: 'test' });
    const provider = new MockAiPlanningProvider();
    const execute = vi.spyOn(provider, 'execute');
    const processor = new AiPlanningProcessorService(prisma, quota, provider, demoConfig);
    await processor.process({ jobId: job.id, organizationId: f.organization.id });
    expect(execute).not.toHaveBeenCalled();
    expect(await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: AiPlanningJobStatus.FAILED, errorCode: 'PROVIDER_MODE_CHANGED', reservationStatus: AiQuotaReservationStatus.RELEASED });
  });

  it('does not expose platform-wide AI usage to organization users', async () => {
    const f = await fixture();

    const usage = await jobs.usage(f.user.id, {
      organizationId: f.organization.id,
      projectId: f.project.id,
    });

    expect(usage).toHaveLength(2);
    expect(usage.map(({ scope }) => scope)).toEqual(
      expect.arrayContaining([
        AiUsageScope.USER,
        AiUsageScope.ORGANIZATION,
      ]),
    );
  });

  it('prevents direct and cascading deletion of reserved AI jobs', async () => {
    const f = await fixture();
    const job = await jobs.request(
      f.user.id,
      requestInput(f, 'reserved-deletion-guard'),
    );

    try {
      await expect(prisma.aiPlanningJob.delete({
        where: { id: job.id },
      })).rejects.toThrow();

      await expect(prisma.aiPlanningDraft.delete({
        where: { id: f.draft.id },
      })).rejects.toThrow();

      expect(await prisma.aiPlanningJob.findUniqueOrThrow({
        where: { id: job.id },
      })).toMatchObject({
        reservationStatus: AiQuotaReservationStatus.RESERVED,
      });
    } finally {
      await jobs.cancel(f.user.id, f.organization.id, job.id);
    }

    await prisma.aiPlanningDraft.delete({
      where: { id: f.draft.id },
    });

    expect(await prisma.aiPlanningJob.findUnique({
      where: { id: job.id },
    })).toBeNull();
  });

  it('preserves pending AI outbox events when the AI queue is disabled', async () => {
    const f = await fixture();
    const job = await jobs.request(
      f.user.id,
      requestInput(f, 'disabled-outbox'),
    );

    const dispatcher = new OutboxDispatcherService(
      prisma,
      {
        enqueueTaskEvent: vi.fn().mockResolvedValue(undefined),
      } as unknown as ConstructorParameters<typeof OutboxDispatcherService>[1],
    );

    try {
      await dispatcher.dispatchBatch();

      const event = await prisma.outboxEvent.findFirstOrThrow({
        where: {
          eventType: 'AI_PLANNING_JOB_REQUESTED',
          payload: { path: ['jobId'], equals: job.id },
        },
      });

      expect(event).toMatchObject({
        attempts: 0,
        publishedAt: null,
        lockedAt: null,
        lockedBy: null,
      });
    } finally {
      await dispatcher.onModuleDestroy();
      await jobs.cancel(f.user.id, f.organization.id, job.id);
    }
  });

  it('uses the persisted reservation bucket when settlement crosses a day boundary', async () => {
    const f = await fixture();
    const jobView = await jobs.request(f.user.id, requestInput(f, 'rollover'));
    const job = await prisma.aiPlanningJob.findUniqueOrThrow({ where: { id: jobView.id } });
    const nextBucket = new Date(job.quotaBucketStart.getTime() + 86_400_000);
    await prisma.aiUsageBucket.createMany({
      data: [
        { scope: AiUsageScope.USER, scopeId: f.user.id, bucketStart: nextBucket },
        { scope: AiUsageScope.ORGANIZATION, scopeId: f.organization.id, bucketStart: nextBucket },
        { scope: AiUsageScope.GLOBAL, scopeId: 'global', bucketStart: nextBucket },
      ],
      skipDuplicates: true,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "AiPlanningJob" WHERE "id" = ${job.id} FOR UPDATE
      `;
      await quota.finish(tx, job, 'settle', 2, 3);
      await tx.aiPlanningJob.update({
        where: { id: job.id },
        data: { status: AiPlanningJobStatus.FAILED, completedAt: new Date() },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    const oldRows = await prisma.aiUsageBucket.findMany({
      where: { bucketStart: job.quotaBucketStart },
    });
    const nextRows = await prisma.aiUsageBucket.findMany({
      where: { bucketStart: nextBucket },
    });
    const fixtureRows = oldRows.filter(
      (row) =>
        (row.scope === AiUsageScope.USER && row.scopeId === f.user.id) ||
        (row.scope === AiUsageScope.ORGANIZATION && row.scopeId === f.organization.id),
    );
    expect(fixtureRows).toHaveLength(2);
    expect(fixtureRows.every(({ usedRequests, reservedRequests, inFlight }) =>
      usedRequests === 1 && reservedRequests === 0 && inFlight === 0
    )).toBe(true);
    expect(nextRows.filter(({ usedRequests }) => usedRequests !== 0)).toEqual([]);
  });
});
