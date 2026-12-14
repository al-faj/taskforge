import { assertAiAssistantAccess } from './ai-assistant-access.js';
import { createHash, randomBytes } from 'node:crypto';

import {
  Injectable,
  Logger,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Role } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service.js';

import {
  readAssistantTaskPageInTransaction,
} from './ai-assistant-source.js';

import {
  assertAssistantProjectConsent,
  reserveAssistantProviderUnits,
} from './ai-assistant-policy.js';

import { buildTaskDocument } from './ai-assistant-document.js';

export const AI_ASSISTANT_INDEX_QUEUE =
  'taskforge-ai-assistant-index';

export const INDEX_JOB_TTL = 10 * 60 * 1000;

export interface AssistantIndexPayload {
  userId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  revision: string;
  expiresAt: number;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAssistantIndexPayload(
  value: unknown,
): value is AssistantIndexPayload {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) return false;

  const data = value as Record<string, unknown>;

  const keys = [
    'userId',
    'organizationId',
    'projectId',
    'taskId',
    'revision',
    'expiresAt',
  ];

  if (
    Object.keys(data).length !== keys.length ||
    !keys.every(key =>
      Object.prototype.hasOwnProperty.call(data, key),
    )
  ) return false;

  for (const key of keys.slice(0, 5)) {
    const id = data[key];

    if (
      typeof id !== 'string' ||
      !UUID_PATTERN.test(id)
    ) return false;
  }

  return (
    typeof data.expiresAt === 'number' &&
    Number.isSafeInteger(data.expiresAt) &&
    data.expiresAt > 0
  );
}

@Injectable()
export class AiAssistantQueueService {
  private readonly logger =
    new Logger(AiAssistantQueueService.name);

  constructor(
    private readonly prisma: PrismaService,

    @InjectQueue(AI_ASSISTANT_INDEX_QUEUE)
    private readonly queue: Queue<AssistantIndexPayload>,
  ) {
    this.queue.on('error', () => {
      this.logger.warn('AI assistant queue connection error');
    });
  }

  async enqueue(
    userId: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    privacyAcknowledged: boolean,
    expectedRevision?: string,
  ) {
    if (privacyAcknowledged !== true) {
      throw new BadRequestException(
        'External AI processing requires acknowledgement',
      );
    }

    const snapshot = await this.prisma.$transaction(
      async tx => {
        const source =
          await readAssistantTaskPageInTransaction(
            tx,
            userId,
            organizationId,
            projectId,
            undefined,
            1,
            [taskId],
          );

        if (
          source.role !== Role.ADMIN &&
          source.role !== Role.MANAGER
        ) {
          throw new ForbiddenException(
            'AI assistant indexing denied',
          );
        }

        const revision =
          await assertAssistantProjectConsent(
            tx, organizationId, projectId, expectedRevision,
          );

        const task = source.items[0];

        if (!task) {
          throw new NotFoundException('Task not found');
        }

        await reserveAssistantProviderUnits(
          tx,
          userId,
          organizationId,
          1,
          'queue',
        );

        return {
          revision,
          hash: buildTaskDocument(task).sourceHash,
        };
      },
      {
        isolationLevel: 'RepeatableRead',
        maxWait: 3000,
        timeout: 10000,
      },
    );

    const payload: AssistantIndexPayload = {
      userId,
      organizationId,
      projectId,
      taskId,
      revision: snapshot.revision,
      expiresAt: Date.now() + INDEX_JOB_TTL,
    };

    if (!isAssistantIndexPayload(payload)) {
      throw new BadRequestException(
        'Invalid indexing scope',
      );
    }

    const digest = createHash('sha256')
      .update(JSON.stringify([
        userId,
        organizationId,
        projectId,
        taskId,
        snapshot.revision,
        snapshot.hash,
      ]))
      .digest('hex');

    return this.queue.add('index-task', payload, {
      jobId: `rag-${randomBytes(32).toString('hex')}`,
      deduplication: { id: digest },

      // No automatic repeated external AI requests.
      attempts: 1,

      removeOnComplete: {
        age: 600,
        count: 500,
      },

      removeOnFail: {
        age: 600,
        count: 500,
      },
    });
  }


  async enqueueProjectPage(
    userId: string,
    organizationId: string,
    projectId: string,
    privacyAcknowledged: boolean,
    after?: string,
  ) {
    if (privacyAcknowledged !== true) {
      throw new BadRequestException(
        'External AI processing requires acknowledgement',
      );
    }

    if (after && !UUID_PATTERN.test(after)) {
      throw new BadRequestException('Invalid task cursor');
    }

    const snapshot = await this.prisma.$transaction(async tx => {
      const role = await assertAiAssistantAccess(
        tx, userId, organizationId, projectId,
      );

      if (role !== Role.ADMIN && role !== Role.MANAGER) {
        throw new ForbiddenException('AI assistant indexing denied');
      }

      const revision = await assertAssistantProjectConsent(
        tx, organizationId, projectId,
      );

      const rows = await tx.task.findMany({
        where: {
          organizationId,
          projectId,
          deletedAt: null,
          ...(after ? { id: { gt: after } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 6,
        select: { id: true },
      });

      return { rows, revision };
    });

    const jobs: {
      jobId: string;
      taskId: string;
      state: string;
    }[] = [];

    let cursor = after ?? null;
    let paused = false;

    for (const task of snapshot.rows.slice(0, 5)) {
      try {
        const job = await this.enqueue(
          userId,
          organizationId,
          projectId,
          task.id,
          true,
          snapshot.revision,
        );

        jobs.push({
          jobId: job.id!,
          taskId: task.id,
          state: await job.getState(),
        });

        cursor = task.id;
      } catch {
        // Do not expose provider, database or queue internals.
        paused = true;
        break;
      }
    }

    await this.prisma.$transaction(async tx => {
      await assertAiAssistantAccess(
        tx, userId, organizationId, projectId,
      );

      await assertAssistantProjectConsent(
        tx, organizationId, projectId, snapshot.revision,
      );
    });

    const hasMore = paused || snapshot.rows.length > 5;

    return {
      jobs,
      paused,
      hasMore,
      nextCursor: hasMore ? cursor : null,
    };
  }

  async status(
    userId: string,
    organizationId: string,
    projectId: string,
    jobId: string,
  ) {
    if (!/^rag-[a-f0-9]{64}$/.test(jobId)) {
      throw new BadRequestException('Invalid indexing job');
    }

    const job = await this.queue.getJob(jobId);

    if (
      !job ||
      !isAssistantIndexPayload(job.data) ||
      job.data.userId !== userId ||
      job.data.organizationId !== organizationId ||
      job.data.projectId !== projectId
    ) {
      throw new NotFoundException('Indexing job not found');
    }

    const state = await job.getState();

    return this.prisma.$transaction(async tx => {
      await assertAiAssistantAccess(
        tx, userId, organizationId, projectId,
      );

      await assertAssistantProjectConsent(
        tx, organizationId, projectId,
        job.data.revision,
      );

      const task = await tx.task.findFirst({
        where: {
          id: job.data.taskId,
          organizationId,
          projectId,
          deletedAt: null,
        },
        select: { id: true },
      });

      if (!task) {
        throw new NotFoundException('Indexing job not found');
      }

      return {
        jobId,
        taskId: task.id,
        state,
      };
    });
  }

}
