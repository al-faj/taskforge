import { askAssistant } from './ai-assistant-query.js';
import {
  readAssistantProjectMetrics,
} from './ai-assistant-metrics.js';

import {
  Queue,
  QueueEvents,
  Worker,
} from 'bullmq';

import {
  AI_ASSISTANT_INDEX_QUEUE,
  AiAssistantQueueService,
  type AssistantIndexPayload,
} from './ai-assistant-queue.service.js';

import {
  processAssistantIndexJob,
} from './ai-assistant-index.processor.js';

import {
  setAssistantProjectConsent,
  reserveAssistantProviderUnits,
} from './ai-assistant-policy.js';

import {
  indexAssistantTask,
  searchAssistantTasks,
} from './ai-assistant-index.js';
import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { PrismaClient, Role, ProjectStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { readAssistantTaskPage } from './ai-assistant-source.js';

const databaseUrl = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!databaseUrl)('RAG PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let service: PrismaService;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);

    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.username !== 'rag_qa' ||
      url.pathname !== '/taskforge_rag_qa' ||
      !url.port
    ) {
      throw new Error('Unsafe integration database');
    }

    prisma = new PrismaClient({
      datasourceUrl: databaseUrl,
    });

    service = prisma as unknown as PrismaService;

    await prisma.$connect();
  });

  beforeEach(async () => {
    await prisma.aiAssistantProviderQuota.deleteMany();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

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
        name: 'Synthetic RAG Organization',
        slug: `rag-${randomUUID()}`,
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
        name: 'Synthetic RAG Project',
      },
    });

    const task = await prisma.task.create({
      data: {
        organizationId: organization.id,
        projectId: project.id,
        createdById: user.id,
        title: 'Build catalog API',
        description: 'Synthetic product catalog',
      },
    });

    await setAssistantProjectConsent(
      service, user.id, organization.id,
      project.id, true, true,
    );

    return { user, organization, project, task };
  }

  it('isolates project data across tenants', async () => {
    const a = await fixture();
    const b = await fixture();

    const result = await readAssistantTaskPage(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
    );

    expect(result.items.map(t => t.id)).toEqual([a.task.id]);

    await expect(
      readAssistantTaskPage(
        service,
        a.user.id,
        b.organization.id,
        b.project.id,
      ),
    ).rejects.toThrow('access denied');

    await expect(
      readAssistantTaskPage(
        service,
        a.user.id,
        a.organization.id,
        b.project.id,
      ),
    ).rejects.toThrow('access denied');
  });

  it('enforces employee membership and revocation', async () => {
    const a = await fixture();

    await prisma.organizationMember.update({
      where: {
        userId_organizationId: {
          userId: a.user.id,
          organizationId: a.organization.id,
        },
      },
      data: { role: Role.EMPLOYEE },
    });

    const read = () => readAssistantTaskPage(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
    );

    await expect(read()).rejects.toThrow('access denied');

    const member = await prisma.projectMember.create({
      data: {
        userId: a.user.id,
        organizationId: a.organization.id,
        projectId: a.project.id,
      },
    });

    expect((await read()).items).toHaveLength(1);

    await prisma.projectMember.delete({
      where: { id: member.id },
    });

    await expect(read()).rejects.toThrow('access denied');
  });

  it('excludes deleted tasks and rejects archived projects', async () => {
    const a = await fixture();

    await prisma.task.update({
      where: { id: a.task.id },
      data: { deletedAt: new Date() },
    });

    const read = () => readAssistantTaskPage(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
    );

    expect((await read()).items).toHaveLength(0);

    await prisma.project.update({
      where: { id: a.project.id },
      data: { status: ProjectStatus.ARCHIVED },
    });

    await expect(read()).rejects.toThrow('access denied');
  });

  it('paginates without duplicate tasks', async () => {
    const a = await fixture();

    await prisma.task.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.project.id,
        createdById: a.user.id,
        title: 'Second synthetic task',
      },
    });

    const first = await readAssistantTaskPage(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
      undefined,
      1,
    );

    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    const second = await readAssistantTaskPage(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
      first.nextCursor!,
      1,
    );

    expect(second.items).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
  });

  it('enforces vector embedding tenant constraints', async () => {
    const a = await fixture();
    const b = await fixture();

    const vector = JSON.stringify([
      1,
      ...Array(767).fill(0),
    ]);

    const insert = (
      taskId: string,
      organizationId: string,
      projectId: string,
      chunkIndex = 0,
      sourceHash = 'a'.repeat(64),
    ) => prisma.$executeRaw`
      INSERT INTO "AiAssistantTaskEmbedding" (
        "taskId",
        "organizationId",
        "projectId",
        "chunkIndex",
        "embeddingModel",
        "sourceHash",
        "embedding"
      )
      VALUES (
        ${taskId},
        ${organizationId},
        ${projectId},
        ${chunkIndex},
        'synthetic-test-model',
        ${sourceHash},
        ${vector}::vector
      )
    `;

    await expect(
      insert(a.task.id, b.organization.id, b.project.id),
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '23503' },
    });

    await expect(
      insert(a.task.id, a.organization.id, a.project.id, -1),
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '23514' },
    });

    await expect(
      insert(a.task.id, a.organization.id, a.project.id, 0, 'invalid'),
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '23514' },
    });

    expect(
      await insert(a.task.id, a.organization.id, a.project.id),
    ).toBe(1);

    await expect(
      insert(a.task.id, a.organization.id, a.project.id),
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '23505' },
    });

    const result = await prisma.$queryRaw<{ taskId: string }[]>`
      SELECT "taskId"
      FROM "AiAssistantTaskEmbedding"
      WHERE "organizationId" = ${a.organization.id}
        AND "projectId" = ${a.project.id}
      ORDER BY "embedding" <=> ${vector}::vector
      LIMIT 1
    `;

    expect(result).toEqual([{ taskId: a.task.id }]);

    await prisma.task.delete({
      where: { id: a.task.id },
    });

    const rows = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count
      FROM "AiAssistantTaskEmbedding"
      WHERE "taskId" = ${a.task.id}
    `;

    expect(rows[0]!.count).toBe(0n);
  });


  it('indexes and retrieves fresh tenant-scoped embeddings', async () => {
    const a = await fixture();
    const b = await fixture();

    const vector = [1, ...Array(767).fill(0)];

    let calls = 0;

    const provider = {
      model: 'synthetic-embedding-v1',
      async embed(contents: readonly string[]) {
        calls++;
        return contents.map(() => vector);
      },
    };

    const scope = {
      userId: a.user.id,
      organizationId: a.organization.id,
      projectId: a.project.id,
      taskId: a.task.id,
    };

    const search = () => searchAssistantTasks(
      service,
      a.user.id,
      a.organization.id,
      a.project.id,
      provider.model,
      vector,
    );

    await expect(
      indexAssistantTask(service, provider, scope, false),
    ).rejects.toThrow('acknowledgement');

    expect(calls).toBe(0);

    await expect(
      indexAssistantTask(service, provider, {
        ...scope,
        organizationId: b.organization.id,
        projectId: b.project.id,
        taskId: b.task.id,
      }, true),
    ).rejects.toThrow('access denied');

    expect(calls).toBe(0);

    expect(
      await indexAssistantTask(service, provider, scope, true),
    ).toEqual({ indexed: 1, reused: false });

    expect(
      await indexAssistantTask(service, provider, scope, true),
    ).toEqual({ indexed: 0, reused: true });

    expect(calls).toBe(1);

    await indexAssistantTask(service, provider, {
      userId: b.user.id,
      organizationId: b.organization.id,
      projectId: b.project.id,
      taskId: b.task.id,
    }, true);

    const found = await search();

    expect(found.sources).toHaveLength(1);
    expect(found.sources[0]!.taskId).toBe(a.task.id);
    expect(found.sources[0]!.distance).toBeCloseTo(0);

    await prisma.task.update({
      where: { id: a.task.id },
      data: { description: 'Updated synthetic content' },
    });

    const stale = await search();

    expect(stale.sources).toHaveLength(0);
    expect(stale.staleCandidates).toBe(1);

    await indexAssistantTask(service, provider, scope, true);

    expect((await search()).sources[0]!.content)
      .toContain('Updated synthetic content');

    const racingProvider = {
      model: 'synthetic-racing-v1',
      async embed(contents: readonly string[]) {
        await prisma.task.update({
          where: { id: a.task.id },
          data: { description: 'Changed during embedding' },
        });
        return contents.map(() => vector);
      },
    };

    await expect(
      indexAssistantTask(service, racingProvider, scope, true),
    ).rejects.toThrow('Task source changed');

    expect((await search()).sources).toHaveLength(0);

    await indexAssistantTask(service, provider, scope, true);

    await prisma.task.update({
      where: { id: a.task.id },
      data: { deletedAt: new Date() },
    });

    expect((await search()).sources).toHaveLength(0);
  });



  it('rejects indexing without project consent and purges on revocation', async () => {
    const a = await fixture();
    const vector = [1, ...Array(767).fill(0)];

    let calls = 0;

    const provider = {
      model: 'synthetic-privacy-v1',
      async embed(contents: readonly string[]) {
        calls++;
        return contents.map(() => vector);
      },
    };

    const scope = {
      userId: a.user.id,
      organizationId: a.organization.id,
      projectId: a.project.id,
      taskId: a.task.id,
    };

    const consent = (enabled: boolean) =>
      setAssistantProjectConsent(
        service, a.user.id, a.organization.id,
        a.project.id, enabled, enabled,
      );

    await consent(false);

    await expect(
      indexAssistantTask(service, provider, scope, true),
    ).rejects.toThrow('project consent required');

    expect(calls).toBe(0);

    await consent(true);

    await indexAssistantTask(service, provider, scope, true);

    expect(calls).toBe(1);

    await consent(false);

    expect(await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count
      FROM "AiAssistantTaskEmbedding"
      WHERE "organizationId" = ${a.organization.id}
        AND "projectId" = ${a.project.id}
    `).toEqual([{ count: 0n }]);

    await expect(
      searchAssistantTasks(
        service, a.user.id, a.organization.id,
        a.project.id, provider.model, vector,
      ),
    ).rejects.toThrow('project consent required');

    await consent(true);

    const racingProvider = {
      model: 'synthetic-revocation-v1',
      async embed(contents: readonly string[]) {
        await consent(false);
        await consent(true);
        return contents.map(() => vector);
      },
    };

    await expect(
      indexAssistantTask(service, racingProvider, scope, true),
    ).rejects.toThrow('project consent required');
  });

  it('restricts project privacy settings to organization admins', async () => {
    const a = await fixture();

    await prisma.organizationMember.update({
      where: {
        userId_organizationId: {
          userId: a.user.id,
          organizationId: a.organization.id,
        },
      },
      data: { role: Role.MANAGER },
    });

    await expect(
      setAssistantProjectConsent(
        service, a.user.id, a.organization.id,
        a.project.id, true, true,
      ),
    ).rejects.toThrow('policy access denied');
  });

  it('enforces atomic user quota limits', async () => {
    const a = await fixture();

    const reserve = () => prisma.$transaction(tx =>
      reserveAssistantProviderUnits(
        tx, a.user.id, a.organization.id, 12,
      ),
    );

    for (let i = 0; i < 5; i++) {
      await reserve();
    }

    await expect(reserve()).rejects.toThrow(
      'usage limit reached',
    );

    const rows = await prisma.$queryRaw<{ used: number }[]>`
      SELECT "used"
      FROM "AiAssistantProviderQuota"
      WHERE "scope" = ${`user:${a.organization.id}:${a.user.id}`}
    `;

    expect(rows).toEqual([{ used: 60 }]);
  });



  it.skipIf(!process.env.TASKFORGE_RAG_QA_REDIS_PORT)(
    'verifies real BullMQ background indexing and revoked jobs',
    async () => {
      const port = Number(
        process.env.TASKFORGE_RAG_QA_REDIS_PORT,
      );

      const password =
        process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;

      if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !password ||
        !/^[a-f0-9]{48}$/.test(password)
      ) {
        throw new Error('Unsafe Redis test configuration');
      }

      const connection = {
        host: '127.0.0.1',
        port,
        password,
        maxRetriesPerRequest: null,
      };

      const queue = new Queue<AssistantIndexPayload>(
        AI_ASSISTANT_INDEX_QUEUE,
        { connection },
      );

      const events = new QueueEvents(
        AI_ASSISTANT_INDEX_QUEUE,
        { connection },
      );

      queue.on('error', () => undefined);
      events.on('error', () => undefined);

      let worker: Worker<AssistantIndexPayload> | undefined;

      try {
        await queue.waitUntilReady();
        await events.waitUntilReady();

        const a = await fixture();

        const serviceQueue = new AiAssistantQueueService(
          service, queue,
        );

        const enqueue = () => serviceQueue.enqueue(
          a.user.id,
          a.organization.id,
          a.project.id,
          a.task.id,
          true,
        );

        const consent = (enabled: boolean) =>
          setAssistantProjectConsent(
            service,
            a.user.id,
            a.organization.id,
            a.project.id,
            enabled,
            enabled,
          );

        const oldJob = await enqueue();

        expect((await enqueue()).id).toBe(oldJob.id);

        expect(Object.keys(oldJob.data).sort()).toEqual([
          'expiresAt',
          'organizationId',
          'projectId',
          'revision',
          'taskId',
          'userId',
        ]);

        await consent(false);
        await consent(true);

        let calls = 0;

        const vector = [1, ...Array(767).fill(0)];

        let failProvider = false;

        const provider = {
          model: 'synthetic-queue-v1',

          async embed(contents: readonly string[]) {
            calls++;

            if (failProvider) {
              throw new Error('Synthetic provider failure');
            }

            return contents.map(() => vector);
          },
        };

        worker = new Worker<AssistantIndexPayload>(
          AI_ASSISTANT_INDEX_QUEUE,

          job => processAssistantIndexJob(
            service, provider, job,
          ),

          {
            connection,
            concurrency: 1,
            maxStalledCount: 0,
          },
        );

        worker.on('error', () => undefined);

        await expect(
          oldJob.waitUntilFinished(events, 10000),
        ).rejects.toThrow('indexing failed');

        expect(calls).toBe(0);

        const freshJob = await enqueue();

        expect(freshJob.id).not.toBe(oldJob.id);

        expect(
          await freshJob.waitUntilFinished(
            events, 10000,
          ),
        ).toEqual({
          indexed: 1,
          reused: false,
        });

        expect(calls).toBe(1);

        const results = await searchAssistantTasks(
          service,
          a.user.id,
          a.organization.id,
          a.project.id,
          provider.model,
          vector,
        );

        expect(results.sources).toHaveLength(1);
        expect(results.sources[0]!.taskId)
          .toBe(a.task.id);

        // Completed jobs must not block fresh indexing.
        const repeated = await enqueue();

        expect(repeated.id).not.toBe(freshJob.id);

        expect(await repeated.waitUntilFinished(
          events, 10000,
        )).toEqual({
          indexed: 0,
          reused: true,
        });

        expect(calls).toBe(1);

        const batch = await serviceQueue.enqueueProjectPage(
          a.user.id,
          a.organization.id,
          a.project.id,
          true,
        );

        expect(batch.jobs).toHaveLength(1);
        expect(batch.paused).toBe(false);
        expect(batch.hasMore).toBe(false);

        const batchJob = await queue.getJob(
          batch.jobs[0]!.jobId,
        );

        expect(batchJob).toBeDefined();

        await batchJob!.waitUntilFinished(events, 10000);

        expect(calls).toBe(1);

        // Verify recovery from an actual failed BullMQ job.
        await prisma.task.update({
          where: { id: a.task.id },
          data: { description: 'Updated synthetic catalog' },
        });

        failProvider = true;

        const failed = await enqueue();

        await expect(failed.waitUntilFinished(
          events, 10000,
        )).rejects.toThrow('indexing failed');

        expect(calls).toBe(2);

        failProvider = false;

        const recovered = await enqueue();

        expect(recovered.id).not.toBe(failed.id);

        expect(await recovered.waitUntilFinished(
          events, 10000,
        )).toEqual({
          indexed: 1,
          reused: false,
        });

        expect(calls).toBe(3);

        // Soft deletion must physically remove stored vectors.
        await prisma.task.update({
          where: { id: a.task.id },
          data: { deletedAt: new Date() },
        });

        expect(await prisma.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*) AS count
          FROM "AiAssistantTaskEmbedding"
          WHERE "taskId" = ${a.task.id}
        `).toEqual([{ count: 0n }]);


      } finally {
        await worker?.close();
        await events.close();
        await queue.close();
      }
    },
    30000,
  );



  it('calculates accurate tenant-scoped task metrics', async () => {
    const a = await fixture();
    await fixture();

    await prisma.task.update({
      where: { id: a.task.id },
      data: {
        dueDate: new Date('2020-01-01T00:00:00Z'),
      },
    });

    const blocker = await prisma.task.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.project.id,
        createdById: a.user.id,
        title: 'Synthetic blocker',
      },
    });

    await prisma.taskDependency.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.project.id,
        taskId: a.task.id,
        blockingTaskId: blocker.id,
      },
    });

    const metrics = () => prisma.$transaction(tx =>
      readAssistantProjectMetrics(
        tx, a.user.id,
        a.organization.id, a.project.id,
      ),
    );

    expect(await metrics()).toEqual({
      total: 2,
      todo: 2,
      inProgress: 0,
      inReview: 0,
      completed: 0,
      overdue: 1,
      blocked: 1,
      completionPercentage: 0,
    });

    await prisma.task.update({
      where: { id: blocker.id },
      data: { status: 'DONE' },
    });

    expect(await metrics()).toMatchObject({
      completed: 1,
      blocked: 0,
      completionPercentage: 50,
    });
  });



  it('rejects stale and unauthorized assistant answers', async () => {
    const a = await fixture();
    const b = await fixture();

    const vector = [1, ...Array(767).fill(0)];

    let embeddingCalls = 0;
    let answerCalls = 0;

    const provider = {
      model: 'synthetic-query-v1',
      async embed(contents: readonly string[]) {
        embeddingCalls++;
        return contents.map(() => vector);
      },
    };

    await indexAssistantTask(service, provider, {
      userId: a.user.id,
      organizationId: a.organization.id,
      projectId: a.project.id,
      taskId: a.task.id,
    }, true);

    const input = {
      userId: a.user.id,
      organizationId: a.organization.id,
      projectId: a.project.id,
      question: 'What should I prioritize?',
      privacyAcknowledged: true,
    };

    const generator = {
      async answer() {
        answerCalls++;

        return {
          answer: 'Review catalog API implementation.',
          citedTaskIds: [a.task.id],
          insufficientContext: false,
        };
      },
    };

    const ask = (
      overrides: Partial<typeof input> = {},
    ) => askAssistant(
      service,
      provider,
      generator,
      { ...input, ...overrides },
    );

    await expect(
      ask({ privacyAcknowledged: false }),
    ).rejects.toThrow('acknowledgement');

    await expect(ask({
      organizationId: b.organization.id,
      projectId: b.project.id,
    })).rejects.toThrow('access denied');

    expect(embeddingCalls).toBe(1);
    expect(answerCalls).toBe(0);

    const result = await ask();

    expect(result.metrics.total).toBe(1);
    expect(result.citedTaskIds).toEqual([a.task.id]);
    expect(result.retrievedChunks).toBe(1);
    expect(answerCalls).toBe(1);

    await expect(
      askAssistant(service, provider, {
        async answer() {
          return {
            answer: 'Invalid citation',
            citedTaskIds: [b.task.id],
            insufficientContext: false,
          };
        },
      }, input),
    ).rejects.toThrow('temporarily unavailable');

    await expect(
      askAssistant(service, provider, {
        async answer() {
          await prisma.task.update({
            where: { id: a.task.id },
            data: {
              description: 'Changed during generation',
            },
          });

          return {
            answer: 'Old answer',
            citedTaskIds: [a.task.id],
            insufficientContext: false,
          };
        },
      }, input),
    ).rejects.toThrow('Project data changed');

    await expect(
      askAssistant(service, provider, {
        async answer() {
          await setAssistantProjectConsent(
            service, a.user.id,
            a.organization.id, a.project.id,
            false, false,
          );

          return {
            answer: 'Revoked answer',
            citedTaskIds: [],
            insufficientContext: true,
          };
        },
      }, input),
    ).rejects.toThrow('project consent required');
  });



  it('enforces concurrent quota reservations without partial consumption', async () => {
    const a = await fixture();

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        prisma.$transaction(tx =>
          reserveAssistantProviderUnits(
            tx,
            a.user.id,
            a.organization.id,
            12,
          ),
        ),
      ),
    );

    expect(results.filter(
      result => result.status === 'fulfilled',
    )).toHaveLength(5);

    expect(results.filter(
      result => result.status === 'rejected',
    )).toHaveLength(3);

    const rows = await prisma.$queryRaw<
      { scope: string; used: number }[]
    >`
      SELECT "scope", "used"
      FROM "AiAssistantProviderQuota"
    `;

    expect(rows).toHaveLength(4);

    for (const row of rows) {
      expect(row.used).toBe(60);
    }
  });

  it('revokes consent and removes vectors when a project is archived', async () => {
    const a = await fixture();

    const vector = [1, ...Array(767).fill(0)];

    const provider = {
      model: 'synthetic-archive-v1',
      async embed(contents: readonly string[]) {
        return contents.map(() => vector);
      },
    };

    const scope = {
      userId: a.user.id,
      organizationId: a.organization.id,
      projectId: a.project.id,
      taskId: a.task.id,
    };

    await indexAssistantTask(
      service, provider, scope, true,
    );

    await prisma.project.update({
      where: { id: a.project.id },
      data: { status: 'ARCHIVED' },
    });

    const policy = await prisma.aiAssistantProjectPolicy.findUnique({
      where: {
        projectId_organizationId: {
          projectId: a.project.id,
          organizationId: a.organization.id,
        },
      },
    });

    expect(policy?.enabled).toBe(false);

    const rows = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count
      FROM "AiAssistantTaskEmbedding"
      WHERE "projectId" = ${a.project.id}
        AND "organizationId" = ${a.organization.id}
    `;

    expect(rows).toEqual([{ count: 0n }]);
  });

});
