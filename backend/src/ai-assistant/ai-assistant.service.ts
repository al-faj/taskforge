import {
  assertAssistantProjectConsent,
} from './ai-assistant-policy.js';

import {
  Injectable,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { Role } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service.js';

import { assertAiAssistantAccess } from './ai-assistant-access.js';

import {
  setAssistantProjectConsent,
} from './ai-assistant-policy.js';

import {
  AiAssistantQueueService,
} from './ai-assistant-queue.service.js';

import {
  GeminiEmbeddingProvider,
} from './ai-assistant-gemini.js';

import { GeminiAnswerProvider } from './ai-assistant-answer.js';
import { askAssistant } from './ai-assistant-query.js';

@Injectable()
export class AiAssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: AiAssistantQueueService,
  ) {}

  private assertEnabled() {
    if (
      process.env.AI_ASSISTANT_ENABLED !== 'true' ||
      (
        process.env.NODE_ENV === 'production' &&
        process.env.AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED !== 'true'
      )
    ) {
      throw new ServiceUnavailableException(
        'AI assistant unavailable',
      );
    }
  }

  async status(
    userId: string,
    organizationId: string,
    projectId: string,
  ) {
    this.assertEnabled();

    return this.prisma.$transaction(async tx => {
      const role = await assertAiAssistantAccess(
        tx, userId, organizationId, projectId,
      );

      const policy = await tx.aiAssistantProjectPolicy.findUnique({
        where: {
          projectId_organizationId: {
            projectId,
            organizationId,
          },
        },
        select: { enabled: true },
      });

      return {
        enabled: policy?.enabled === true,
        canManageConsent: role === Role.ADMIN,
        canIndex:
          role === Role.ADMIN || role === Role.MANAGER,
      };
    });
  }

  async listTasks(
    userId: string,
    organizationId: string,
    projectId: string,
    after?: string,
  ) {
    this.assertEnabled();

    if (
      after != null &&
      (
        typeof after !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(after)
      )
    ) {
      throw new BadRequestException('Invalid task cursor');
    }


    return this.prisma.$transaction(async tx => {
      await assertAiAssistantAccess(
        tx, userId, organizationId, projectId,
      );

      await assertAssistantProjectConsent(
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
        take: 21,
        select: {
          id: true,
          title: true,
        },
      });

      const items = rows.slice(0, 20);
      const hasMore = rows.length > 20;

      return {
        items,
        hasMore,
        nextCursor: hasMore
          ? items[items.length - 1]!.id
          : null,
      };
    });
  }

  async setConsent(
    userId: string,
    organizationId: string,
    projectId: string,
    enabled: boolean,
    privacyAcknowledged: boolean,
  ) {
    this.assertEnabled();

    return setAssistantProjectConsent(
      this.prisma,
      userId,
      organizationId,
      projectId,
      enabled,
      privacyAcknowledged,
    );
  }

  async enqueue(
    userId: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    privacyAcknowledged: boolean,
  ) {
    this.assertEnabled();

    const job = await this.queue.enqueue(
      userId,
      organizationId,
      projectId,
      taskId,
      privacyAcknowledged,
    );

    return {
      jobId: job.id!,
      taskId,
      state: await job.getState(),
    };
  }

  async enqueueProjectPage(
    userId: string,
    organizationId: string,
    projectId: string,
    privacyAcknowledged: boolean,
    after?: string,
  ) {
    this.assertEnabled();

    return this.queue.enqueueProjectPage(
      userId, organizationId, projectId,
      privacyAcknowledged, after,
    );
  }

  async indexStatus(
    userId: string,
    organizationId: string,
    projectId: string,
    jobId: string,
  ) {
    this.assertEnabled();

    return this.queue.status(
      userId, organizationId, projectId, jobId,
    );
  }

  async ask(
    userId: string,
    organizationId: string,
    projectId: string,
    question: string,
    privacyAcknowledged: boolean,
  ) {
    this.assertEnabled();

    const key = process.env.AI_ASSISTANT_GEMINI_API_KEY;

    if (!key || !/^[A-Za-z0-9._-]{20,256}$/.test(key)) {
      throw new ServiceUnavailableException(
        'AI assistant unavailable',
      );
    }

    return askAssistant(
      this.prisma,
      new GeminiEmbeddingProvider(key),
      new GeminiAnswerProvider(key),
      {
        userId,
        organizationId,
        projectId,
        question,
        privacyAcknowledged,
      },
    );
  }
}
