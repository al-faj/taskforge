import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

import { assertAiAssistantAccess } from './ai-assistant-access.js';

import {
  assertAssistantProjectConsent,
  reserveAssistantProviderUnits,
} from './ai-assistant-policy.js';

import {
  searchAssistantTasks,
} from './ai-assistant-index.js';

import {
  readAssistantTaskPageInTransaction,
} from './ai-assistant-source.js';

import { chunkTask } from './ai-assistant-document.js';

import {
  readAssistantProjectMetrics,
  type AssistantProjectMetrics,
} from './ai-assistant-metrics.js';

import type {
  AssistantEmbeddingProvider,
} from './ai-assistant-embedding.js';

import type {
  AssistantAnswerProvider,
} from './ai-assistant-answer.js';

interface QueryInput {
  userId: string;
  organizationId: string;
  projectId: string;
  question: string;
  privacyAcknowledged: boolean;
}

interface RetrievedSource {
  taskId: string;
  chunkIndex: number;
  content: string;
}

const options = {
  isolationLevel: 'RepeatableRead' as const,
  maxWait: 3000,
  timeout: 10000,
};

export async function askAssistant(
  prisma: PrismaService,
  embeddings: AssistantEmbeddingProvider,
  generator: AssistantAnswerProvider,
  input: QueryInput,
) {
  const {
    userId,
    organizationId,
    projectId,
  } = input;

  if (input.privacyAcknowledged !== true) {
    throw new BadRequestException(
      'External AI processing requires acknowledgement',
    );
  }

  if (
    typeof input.question !== 'string' ||
    !input.question.trim() ||
    input.question.length > 1000 ||
    Buffer.byteLength(input.question, 'utf8') > 4000
  ) {
    throw new BadRequestException(
      'Invalid assistant question',
    );
  }

  const question = input.question.trim();

  const revision = await prisma.$transaction(async tx => {
    await assertAiAssistantAccess(
      tx, userId, organizationId, projectId,
    );

    const revision = await assertAssistantProjectConsent(
      tx, organizationId, projectId,
    );

    await reserveAssistantProviderUnits(
      tx, userId, organizationId, 1,
    );

    return revision;
  }, options);

  let queryVector: unknown;

  try {
    const result = await embeddings.embed(
      [question], 'query',
    );

    if (!Array.isArray(result) || result.length !== 1) {
      throw new Error('Invalid embedding result');
    }

    queryVector = result[0];
  } catch {
    throw new ServiceUnavailableException(
      'AI assistant temporarily unavailable',
    );
  }

  const retrieval = await searchAssistantTasks(
    prisma,
    userId,
    organizationId,
    projectId,
    embeddings.model,
    queryVector,
    6,
    revision,
  );

  const sources: RetrievedSource[] = retrieval.sources;

  async function verifyContext(
    tx: Prisma.TransactionClient,
  ) {
    await assertAiAssistantAccess(
      tx, userId, organizationId, projectId,
    );

    await assertAssistantProjectConsent(
      tx, organizationId, projectId, revision,
    );

    const ids = [...new Set(
      sources.map(source => source.taskId),
    )];

    if (ids.length) {
      const current = await readAssistantTaskPageInTransaction(
        tx,
        userId,
        organizationId,
        projectId,
        undefined,
        ids.length,
        ids,
      );

      const documents = new Map(
        current.items.map(task => [
          task.id,
          chunkTask(task),
        ]),
      );

      for (const source of sources) {
        const chunk = documents
          .get(source.taskId)?.[source.chunkIndex];

        if (!chunk || chunk.content !== source.content) {
          throw new ConflictException(
            'Project data changed; ask again',
          );
        }
      }
    }

    return readAssistantProjectMetrics(
      tx, userId, organizationId, projectId,
    );
  }

  const metrics = await prisma.$transaction(async tx => {
    const current = await verifyContext(tx);

    // Generation uses more budget than one embedding input.
    await reserveAssistantProviderUnits(
      tx, userId, organizationId, 8,
    );

    return current;
  }, options);

  let answer;

  try {
    answer = await generator.answer({
      question,
      metrics,
      sources: sources.map(source => ({
        taskId: source.taskId,
        content: source.content,
      })),
    });

    const permitted = new Set(
      sources.map(source => source.taskId),
    );

    if (
      typeof answer.answer !== 'string' ||
      !answer.answer.trim() ||
      answer.answer.length > 6000 ||
      !Array.isArray(answer.citedTaskIds) ||
      answer.citedTaskIds.length > sources.length ||
      answer.citedTaskIds.some(id => !permitted.has(id)) ||
      typeof answer.insufficientContext !== 'boolean'
    ) {
      throw new Error('Invalid answer');
    }
  } catch {
    throw new ServiceUnavailableException(
      'AI assistant temporarily unavailable',
    );
  }

  // Reject stale responses or revoked permissions.
  await prisma.$transaction(async tx => {
    const current = await verifyContext(tx);

    const keys = Object.keys(metrics) as
      (keyof AssistantProjectMetrics)[];

    if (keys.some(key => current[key] !== metrics[key])) {
      throw new ConflictException(
        'Project data changed; ask again',
      );
    }
  }, options);

  return {
    answer: answer.answer,
    citedTaskIds: [...new Set(answer.citedTaskIds)],
    insufficientContext:
      answer.insufficientContext || sources.length === 0,
    metrics,
    retrievedChunks: sources.length,
    staleCandidates: retrieval.staleCandidates,
  };
}
