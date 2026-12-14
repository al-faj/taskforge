import {
  assertAssistantProjectConsent,
  reserveAssistantProviderUnits,
} from './ai-assistant-policy.js';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { Role } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service.js';

import { assertAiAssistantAccess } from './ai-assistant-access.js';

import {
  readAssistantTaskPageInTransaction,
} from './ai-assistant-source.js';

import { chunkTask } from './ai-assistant-document.js';

import { toPgVector } from './ai-assistant-vector.js';

import {
  validateEmbeddingModel,
  type AssistantEmbeddingProvider,
} from './ai-assistant-embedding.js';

const transactionOptions = {
  isolationLevel: 'RepeatableRead' as const,
  maxWait: 3_000,
  timeout: 10_000,
};

interface TaskScope {
  userId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
}

function assertIndexingRole(role: Role) {
  if (role !== Role.ADMIN && role !== Role.MANAGER) {
    throw new ForbiddenException('AI assistant indexing denied');
  }
}

export async function indexAssistantTask(
  prisma: PrismaService,
  provider: AssistantEmbeddingProvider,
  scope: TaskScope,
  privacyAcknowledged: boolean,
  expectedRevision?: string,
) {
  if (privacyAcknowledged !== true) {
    throw new BadRequestException(
      'External AI processing requires acknowledgement',
    );
  }

  const {
    userId,
    organizationId,
    projectId,
    taskId,
  } = scope;

  const model = validateEmbeddingModel(provider.model);

  const snapshot = await prisma.$transaction(async tx => {
    const source = await readAssistantTaskPageInTransaction(
      tx, userId, organizationId, projectId,
      undefined, 1, [taskId],
    );

    assertIndexingRole(source.role);

    const revision = await assertAssistantProjectConsent(
      tx, organizationId, projectId, expectedRevision,
    );

    const task = source.items[0];

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    const chunks = chunkTask(task);

    const stored = await tx.$queryRaw<{
      chunkIndex: number;
      sourceHash: string;
    }[]>`
      SELECT "chunkIndex", "sourceHash"
      FROM "AiAssistantTaskEmbedding"
      WHERE "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "taskId" = ${taskId}
        AND "embeddingModel" = ${model}
      ORDER BY "chunkIndex"
    `;

    const unchanged =
      stored.length === chunks.length &&
      stored.every((row, index) =>
        row.chunkIndex === chunks[index]!.chunkIndex &&
        row.sourceHash === chunks[index]!.sourceHash
      );

    if (!unchanged) {
      await reserveAssistantProviderUnits(
        tx, userId, organizationId, chunks.length,
      );
    }

    return { chunks, unchanged, revision };
  }, transactionOptions);

  if (snapshot.unchanged) {
    return { indexed: 0, reused: true };
  }

  // No database transaction remains open during provider calls.
  const embeddings = await provider.embed(
    snapshot.chunks.map(chunk => chunk.content),
    'document',
  );

  if (
    !Array.isArray(embeddings) ||
    embeddings.length !== snapshot.chunks.length
  ) {
    throw new Error('Invalid embedding response count');
  }

  const vectors = embeddings.map(toPgVector);

  return prisma.$transaction(async tx => {
    const role = await assertAiAssistantAccess(
      tx, userId, organizationId, projectId,
    );

    assertIndexingRole(role);

    await assertAssistantProjectConsent(
      tx, organizationId, projectId, snapshot.revision,
    );

    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"
      FROM "Task"
      WHERE "id" = ${taskId}
        AND "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "deletedAt" IS NULL
      FOR UPDATE
    `;

    if (locked.length !== 1) {
      throw new ConflictException('Task source changed');
    }

    const current = await readAssistantTaskPageInTransaction(
      tx, userId, organizationId, projectId,
      undefined, 1, [taskId],
    );

    const task = current.items[0];

    if (!task) {
      throw new ConflictException('Task source changed');
    }

    const currentChunks = chunkTask(task);

    if (
      currentChunks.length !== snapshot.chunks.length ||
      currentChunks.some((chunk, index) =>
        chunk.sourceHash !== snapshot.chunks[index]!.sourceHash
      )
    ) {
      throw new ConflictException('Task source changed');
    }

    await tx.$executeRaw`
      DELETE FROM "AiAssistantTaskEmbedding"
      WHERE "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "taskId" = ${taskId}
        AND "embeddingModel" = ${model}
    `;

    for (const [index, chunk] of snapshot.chunks.entries()) {
      await tx.$executeRaw`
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
          ${chunk.chunkIndex},
          ${model},
          ${chunk.sourceHash},
          ${vectors[index]!}::vector
        )
      `;
    }

    return {
      indexed: snapshot.chunks.length,
      reused: false,
    };
  }, transactionOptions);
}

export async function searchAssistantTasks(
  prisma: PrismaService,
  userId: string,
  organizationId: string,
  projectId: string,
  embeddingModel: string,
  queryEmbedding: unknown,
  limit = 6,
  expectedRevision?: string,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new BadRequestException('Invalid search limit');
  }

  const model = validateEmbeddingModel(embeddingModel);
  const vector = toPgVector(queryEmbedding);
  const candidateLimit = limit * 8;

  return prisma.$transaction(async tx => {
    await assertAiAssistantAccess(
      tx, userId, organizationId, projectId,
    );

    await assertAssistantProjectConsent(
      tx, organizationId, projectId, expectedRevision,
    );

    const candidates = await tx.$queryRaw<{
      taskId: string;
      chunkIndex: number;
      sourceHash: string;
      distance: number;
    }[]>`
      SELECT
        e."taskId",
        e."chunkIndex",
        e."sourceHash",
        (e."embedding" <=> ${vector}::vector)::float8 AS distance
      FROM "AiAssistantTaskEmbedding" e
      INNER JOIN "Task" t
        ON t."id" = e."taskId"
        AND t."organizationId" = e."organizationId"
        AND t."projectId" = e."projectId"
      WHERE e."organizationId" = ${organizationId}
        AND e."projectId" = ${projectId}
        AND e."embeddingModel" = ${model}
        AND t."deletedAt" IS NULL
      ORDER BY distance, e."taskId", e."chunkIndex"
      LIMIT ${candidateLimit}
    `;

    if (!candidates.length) {
      return { sources: [], staleCandidates: 0 };
    }

    const ids = [...new Set(
      candidates.map(candidate => candidate.taskId),
    )];

    const current = await readAssistantTaskPageInTransaction(
      tx, userId, organizationId, projectId,
      undefined, ids.length, ids,
    );

    const documents = new Map(
      current.items.map(task => [task.id, chunkTask(task)]),
    );

    const sources: {
      taskId: string;
      chunkIndex: number;
      content: string;
      distance: number;
    }[] = [];

    let staleCandidates = 0;

    for (const candidate of candidates) {
      const chunk = documents
        .get(candidate.taskId)?.[candidate.chunkIndex];

      if (
        !chunk ||
        chunk.sourceHash !== candidate.sourceHash ||
        !Number.isFinite(candidate.distance)
      ) {
        staleCandidates++;
        continue;
      }

      if (sources.length < limit) {
        sources.push({
          taskId: candidate.taskId,
          chunkIndex: candidate.chunkIndex,
          content: chunk.content,
          distance: candidate.distance,
        });
      }
    }

    return { sources, staleCandidates };
  }, transactionOptions);
}
