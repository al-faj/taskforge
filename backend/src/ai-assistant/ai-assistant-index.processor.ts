import { Inject } from '@nestjs/common';
import {
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';

import {
  UnrecoverableError,
  type Job,
} from 'bullmq';

import { PrismaService } from '../prisma/prisma.service.js';

import type {
  AssistantEmbeddingProvider,
} from './ai-assistant-embedding.js';

import {
  indexAssistantTask,
} from './ai-assistant-index.js';

import {
  AI_ASSISTANT_INDEX_QUEUE,
  INDEX_JOB_TTL,
  isAssistantIndexPayload,
} from './ai-assistant-queue.service.js';

export const ASSISTANT_EMBEDDING_PROVIDER =
  Symbol('ASSISTANT_EMBEDDING_PROVIDER');

export async function processAssistantIndexJob(
  prisma: PrismaService,
  provider: AssistantEmbeddingProvider,
  job: Pick<Job<unknown>, 'name' | 'data'>,
) {
  if (
    job.name !== 'index-task' ||
    !isAssistantIndexPayload(job.data)
  ) {
    throw new UnrecoverableError(
      'Invalid AI assistant indexing job',
    );
  }

  const data = job.data;
  const now = Date.now();

  if (
    data.expiresAt <= now ||
    data.expiresAt > now + INDEX_JOB_TTL
  ) {
    throw new UnrecoverableError(
      'AI assistant indexing job expired',
    );
  }

  try {
    return await indexAssistantTask(
      prisma,
      provider,
      {
        userId: data.userId,
        organizationId: data.organizationId,
        projectId: data.projectId,
        taskId: data.taskId,
      },
      true,
      data.revision,
    );
  } catch {
    // Never expose source text, credentials or provider errors.
    throw new UnrecoverableError(
      'AI assistant indexing failed',
    );
  }
}

@Processor(AI_ASSISTANT_INDEX_QUEUE, {
  concurrency: 1,
  maxStalledCount: 0,
})
export class AiAssistantIndexProcessor
  extends WorkerHost {

  constructor(
    private readonly prisma: PrismaService,

    @Inject(ASSISTANT_EMBEDDING_PROVIDER)
    private readonly provider: AssistantEmbeddingProvider,
  ) {
    super();
  }

  async process(job: Job<unknown>) {
    return processAssistantIndexJob(
      this.prisma,
      this.provider,
      job,
    );
  }
}
