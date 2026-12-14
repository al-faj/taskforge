import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertAiAssistantAccess } from './ai-assistant-access.js';
import {
  assertAssistantProjectConsent,
  reserveAssistantProviderUnits,
} from './ai-assistant-policy.js';
import {
  ForgeConversationProviderHttpError,
  generateForgeConversationAnswer,
  type ForgeConversationMode,
  type ForgeConversationSource,
} from './forge-conversation-answer.js';

import { readAssistantProjectMetrics, type AssistantProjectMetrics } from './ai-assistant-metrics.js';
import { readForgeProjectContext, type ProjectCitation, type ProjectEvidence } from './forge-project-context.js';

const PROVIDER_DEADLINE_MS = 45_000;
const RETRY_DELAY_MS = 750;
const MAX_MESSAGES = 80;
const MAX_MESSAGE_LENGTH = 900;
const TX_OPTIONS = {
  isolationLevel: 'RepeatableRead' as const,
  maxWait: 3000,
  timeout: 10000,
};

type Context = {
  sources: ForgeConversationSource[];
  hasEarlierMessages: boolean;
  truncatedMessages: boolean;
  signature: string;
  taskTitle: string;
  projectSources?: ProjectEvidence[];
  projectMetrics?: AssistantProjectMetrics;
};

@Injectable()
export class ForgeConversationService {
  constructor(private readonly prisma: PrismaService) {}

  private enabled() {
    if (
      process.env.AI_ASSISTANT_ENABLED !== 'true' ||
      (process.env.NODE_ENV === 'production' &&
        process.env.AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED !== 'true')
    ) {
      throw new ServiceUnavailableException('AI assistant unavailable');
    }
    const key = process.env.AI_ASSISTANT_GEMINI_API_KEY;
    if (!key || !/^[A-Za-z0-9._-]{20,256}$/.test(key)) {
      throw new ServiceUnavailableException('AI assistant unavailable');
    }
    return key;
  }

  private async readContext(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    projectId: string,
    taskId: string | undefined,
    mode: ForgeConversationMode,
    cutoff: Date | null,
    revision?: string,
  ): Promise<{ context: Context; revision: string }> {
    await assertAiAssistantAccess(tx, userId, organizationId, projectId);
    const consentRevision = await assertAssistantProjectConsent(
      tx, organizationId, projectId, revision,
    );
    if (taskId === undefined) {
      const metrics = await readAssistantProjectMetrics(tx, userId, organizationId, projectId);
      const project = await readForgeProjectContext(tx, organizationId, projectId, cutoff, metrics);
      return { context: { ...project, projectSources: project.sources, projectMetrics: metrics }, revision: consentRevision };
    }
    const task = await tx.task.findFirst({
      where: { id: taskId, organizationId, projectId, deletedAt: null },
      select: { id: true, title: true },
    });
    if (!task) throw new ForbiddenException('Discussion access denied');
    const messages = await tx.taskComment.findMany({
      where: {
        organizationId, taskId, deletedAt: null,
        ...(mode === 'CATCH_UP' && cutoff ? { createdAt: { gte: cutoff } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_MESSAGES + 1,
      select: {
        id: true, content: true, authorId: true,
        parentId: true, createdAt: true, updatedAt: true,
        author: { select: { user: { select: { name: true } } } },
      },
    });
    const hasEarlierMessages = messages.length > MAX_MESSAGES;
    const selected = messages.slice(0, MAX_MESSAGES).reverse();
    const signature = JSON.stringify({
      taskTitle: task.title,
      hasEarlierMessages,
      messages: selected.map(message => [
        message.id, message.authorId, message.parentId,
        message.createdAt.toISOString(), message.updatedAt.toISOString(),
        message.content, message.author.user.name,
      ]),
    });
    const context: Context = {
      taskTitle: task.title,
      signature,
      hasEarlierMessages,
      truncatedMessages: selected.some(message => message.content.length > MAX_MESSAGE_LENGTH),
      sources: selected.map(message => ({
        id: message.id,
        authorName: message.author.user.name.slice(0, 100),
        createdAt: message.createdAt.toISOString(),
        parentId: message.parentId,
        content: message.content.slice(0, MAX_MESSAGE_LENGTH),
      })),
    };
    return { context, revision: consentRevision };
  }

  async execute(input: {
    userId: string;
    organizationId: string;
    projectId: string;
    taskId?: string;
    mode: string;
    question?: string | null;
    privacyAcknowledged: boolean;
  }) {
    const key = this.enabled();
    if (input.privacyAcknowledged !== true) {
      throw new BadRequestException('External AI processing requires acknowledgement');
    }
    if (!['SUMMARIZE', 'CATCH_UP', 'DECISIONS', 'ASK'].includes(input.mode)) {
      throw new BadRequestException('Invalid discussion AI mode');
    }
    const mode = input.mode as ForgeConversationMode;
    const question = (input.question ?? '').trim();
    if (
      (mode === 'ASK' && !question) || question.length > 1000 ||
      Buffer.byteLength(question, 'utf8') > 4000 ||
      (mode !== 'ASK' && question.length > 0)
    ) {
      throw new BadRequestException('Invalid Forge AI question');
    }
    const { userId, organizationId, projectId, taskId } = input;
    const projectScope = taskId === undefined;
    const cutoff = mode === 'CATCH_UP'
      ? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
      : null;

    const initial = await this.prisma.$transaction(
      tx => this.readContext(tx, userId, organizationId, projectId, taskId, mode, cutoff),
      TX_OPTIONS,
    );
    const context = initial.context;
    if (context.sources.length === 0) {
      return {
        answer: projectScope ? 'No visible project evidence is available in this scope.' : mode === 'CATCH_UP'
          ? 'No discussion messages were posted in the last seven days.'
          : 'There are no visible messages in this discussion to analyze.',
        citedCommentIds: [] as string[],
        citations: [] as ProjectCitation[],
        insufficientContext: true,
        reviewedMessages: 0,
        hasEarlierMessages: false,
        truncatedMessages: false,
      };
    }

    const assertCurrent = async (tx: Prisma.TransactionClient) => {
      const current = await this.readContext(
        tx, userId, organizationId, projectId, taskId,
        mode, cutoff, initial.revision,
      );
      if (current.context.signature !== context.signature) {
        throw new ConflictException('Discussion changed; ask again');
      }
    };

    // Exact factual questions need no external inference. Keep the existing access,
    // consent, acknowledgement and evidence revalidation requirements intact.
    const normalizedQuestion = question.toLowerCase().replace(/[?!.]+$/, '').trim();
    if (projectScope && mode === 'ASK' && context.projectMetrics &&
      ['what is the current project completion percentage', 'what is the project completion percentage',
        'project completion percentage'].includes(normalizedQuestion)) {
      const metrics = context.projectMetrics;
      const evidence = context.projectSources?.find(source => source.citation.kind === 'PROJECT_METRICS');
      if (evidence) {
        await this.prisma.$transaction(assertCurrent, TX_OPTIONS);
        return {
          answer: `Current project completion: ${metrics.completionPercentage}% by done-task count (${metrics.completed} of ${metrics.total} live tasks, including subtasks). This is a database-calculated snapshot.`,
          citedCommentIds: [] as string[],
          citations: [evidence.citation],
          insufficientContext: false,
          reviewedMessages: 1,
          hasEarlierMessages: false,
          truncatedMessages: false,
        };
      }
    }

    // Revalidate before external transfer. Quota is reserved atomically on the DB.
    await this.prisma.$transaction(async tx => {
      await assertCurrent(tx);
      await reserveAssistantProviderUnits(tx, userId, organizationId, 8);
    }, TX_OPTIONS);

    const providerInput = {
      mode, question, taskTitle: context.taskTitle,
      sources: context.sources,
      hasEarlierMessages: context.hasEarlierMessages,
      truncatedMessages: context.truncatedMessages,
      projectScope,
    };
    const started = performance.now();
    const remaining = () => Math.floor(PROVIDER_DEADLINE_MS - (performance.now() - started));
    let answer;
    try {
      answer = await generateForgeConversationAnswer(key, providerInput);
    } catch (error) {
      // Retry only an explicit HTTP 503. Never retry ambiguous transport errors,
      // invalid responses, 429s, authorization failures or other statuses.
      if (!(error instanceof ForgeConversationProviderHttpError) || error.status !== 503 ||
          remaining() < RETRY_DELAY_MS + 2_000) {
        throw new ServiceUnavailableException('AI assistant temporarily unavailable');
      }
      await new Promise<void>(resolve => setTimeout(resolve, RETRY_DELAY_MS));
      // Do not resend data after revocation or edits. Each external attempt
      // consumes the existing quota; there is no quota bypass or refund.
      await this.prisma.$transaction(async tx => {
        await assertCurrent(tx);
        if (remaining() < 1_000) {
          throw new ServiceUnavailableException('AI assistant temporarily unavailable');
        }
        await reserveAssistantProviderUnits(tx, userId, organizationId, 8);
      }, TX_OPTIONS);
      const timeoutMs = remaining();
      if (timeoutMs < 1_000) {
        throw new ServiceUnavailableException('AI assistant temporarily unavailable');
      }
      try {
        answer = await generateForgeConversationAnswer(key, providerInput, undefined, timeoutMs);
      } catch {
        throw new ServiceUnavailableException('AI assistant temporarily unavailable');
      }
    }

    // Do not return an answer after access revocation, deletion or moderation edits.
    await this.prisma.$transaction(assertCurrent, TX_OPTIONS);

    const citations = context.projectSources
      ? answer.citedCommentIds.flatMap(id => {
        const evidence = context.projectSources?.find(source => source.id === id);
        return evidence ? [evidence.citation] : [];
      }) : [];
    return {
      ...answer,
      citedCommentIds: projectScope ? [] : answer.citedCommentIds,
      citations,
      reviewedMessages: context.sources.length,
      hasEarlierMessages: context.hasEarlierMessages,
      truncatedMessages: context.truncatedMessages,
    };
  }
}
