import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiPlanningDraftStatus,
  AiPlanningJobStatus,
  AiQuotaReservationStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertLockedAiPlanningAccess } from './ai-planning-access.js';
import {
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
  AI_PROVIDER_REQUESTS_PER_MINUTE,
  isN8nEnabled,
  isSafePacificDispatchWindow,
} from './ai-planning.constants.js';
import { AiPlanningRateLimitService } from './ai-planning-rate-limit.service.js';
import type { AiProviderInput } from './ai-planning-provider.js';
import {
  canonicalJson,
  assertConfiguredProviderInput,
} from './ai-planning-webhook-security.js';
import { validateProviderInput } from './ai-planning-provider-validation.js';
import { validatePlannerDocument } from './planner-document.js';

function deny(): never {
  throw new UnauthorizedException('AI planning verification failed');
}

@Injectable()
export class AiPlanningDispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly rateLimit: AiPlanningRateLimitService,
  ) {}

  async authorize(nonce: string, payload: AiProviderInput): Promise<number> {
    if (
      !isN8nEnabled(
        this.config.get<string>('AI_PLANNER_PROVIDER'),
        this.config.get<string>('NODE_ENV'),
        this.config.get<string>('AI_N8N_PRODUCTION_ENABLED'),
      ) ||
      !/^[0-9a-f]{32}$/.test(nonce)
    )
      deny();
    const jobId = `${nonce.slice(0, 8)}-${nonce.slice(8, 12)}-${nonce.slice(12, 16)}-${nonce.slice(16, 20)}-${nonce.slice(20)}`;
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Serialize durable provider dispatches across API processes. ReadCommitted
          // gives the quota query a fresh snapshot after this advisory lock.
          await tx.$executeRaw`SET LOCAL lock_timeout = '1500ms'`;
          await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(742831, 4)`;
          const candidate = await tx.aiPlanningJob.findUnique({
            where: { id: jobId },
          });
          if (!candidate || candidate.provider !== 'n8n') deny();
          await assertLockedAiPlanningAccess(
            tx,
            candidate.requestedById,
            candidate.organizationId,
            candidate.projectId,
          );
          await tx.$queryRaw`
          SELECT "id" FROM "AiPlanningDraft"
          WHERE "id" = ${candidate.draftId} AND "organizationId" = ${candidate.organizationId}
          FOR UPDATE
        `;
          await tx.$queryRaw`
          SELECT "id" FROM "AiPlanningJob" WHERE "id" = ${jobId} FOR UPDATE
        `;
          const job = await tx.aiPlanningJob.findUnique({
            where: { id: jobId },
          });
          const draft = await tx.aiPlanningDraft.findUnique({
            where: { id: candidate.draftId },
          });
          const [clock] = await tx.$queryRaw<
            { now: Date }[]
          >`SELECT clock_timestamp() AS now`;
          if (!clock) deny();
          const now = clock.now;
          if (
            !job ||
            !draft ||
            job.provider !== 'n8n' ||
            draft.status !== AiPlanningDraftStatus.DRAFT ||
            draft.currentVersion !== job.baseVersion ||
            job.status !== AiPlanningJobStatus.RUNNING ||
            job.reservationStatus !== AiQuotaReservationStatus.RESERVED ||
            job.cancelRequestedAt ||
            !job.providerAttemptedAt ||
            !job.leaseExpiresAt ||
            job.providerAttemptedAt.getTime() > now.getTime() + 1000 ||
            now.getTime() - job.providerAttemptedAt.getTime() > 15_000 ||
            job.leaseExpiresAt.getTime() - now.getTime() < 40_000 ||
            !isSafePacificDispatchWindow(job.quotaBucketStart, now)
          )
            deny();
          if (
            job.organizationId !== candidate.organizationId ||
            job.projectId !== candidate.projectId ||
            job.requestedById !== candidate.requestedById ||
            job.draftId !== candidate.draftId ||
            draft.organizationId !== job.organizationId ||
            draft.projectId !== job.projectId
          )
            deny();

          const version = await tx.aiPlanningDraftVersion.findUnique({
            where: {
              draftId_version: {
                draftId: job.draftId,
                version: job.baseVersion,
              },
            },
            select: { document: true },
          });

          if (!version) deny();

          const expectedPayload = validateProviderInput({
            action: job.action,
            requirements: draft.requirements,
            instruction: job.instruction,
            baseDocument: validatePlannerDocument(version.document),
          });

          assertConfiguredProviderInput(
            payload,
            this.config.get<string>('AI_N8N_GENERAL_PLANNING') === 'true',
          );

          const validatedPayload = validateProviderInput(payload);

          if (
            canonicalJson(payload) !== canonicalJson(validatedPayload) ||
            canonicalJson(validatedPayload) !== canonicalJson(expectedPayload)
          )
            deny();

          if (await tx.aiProviderDispatch.findUnique({ where: { jobId } }))
            deny();
          const configuredLimit = Number(
            this.config.get<string>('AI_PLANNER_GLOBAL_DAILY_LIMIT') ?? 100,
          );
          if (
            !Number.isInteger(configuredLimit) ||
            configuredLimit < 1 ||
            configuredLimit > 100
          )
            deny();
          const dayCount = await tx.aiProviderDispatch.count({
            where: { bucketStart: job.quotaBucketStart },
          });
          if (dayCount >= configuredLimit) deny();
          // A 120-second durable window is deliberately more conservative than
          // the 60-second Redis window; it covers workflow scheduling skew.
          const recent = await tx.aiProviderDispatch.aggregate({
            where: { dispatchedAt: { gt: new Date(now.getTime() - 120_000) } },
            _count: { _all: true },
            _sum: { inputTokenBudget: true },
          });
          if (
            recent._count._all >= AI_PROVIDER_REQUESTS_PER_MINUTE ||
            (recent._sum.inputTokenBudget ?? 0) +
              AI_PROVIDER_INPUT_TOKEN_RESERVATION >
              AI_PROVIDER_INPUT_TOKENS_PER_MINUTE
          )
            deny();
          // Redis is a second fail-closed gate, not the durable source of truth.
          if (!(await this.rateLimit.reserve()).allowed) deny();
          const [fresh] = await tx.$queryRaw<
            { now: Date }[]
          >`SELECT clock_timestamp() AS now`;
          if (
            !fresh ||
            !isSafePacificDispatchWindow(job.quotaBucketStart, fresh.now) ||
            fresh.now.getTime() - job.providerAttemptedAt.getTime() > 15_000 ||
            job.leaseExpiresAt.getTime() - fresh.now.getTime() < 40_000
          )
            deny();
          await tx.aiProviderDispatch.create({
            data: {
              jobId,
              dispatchedAt: fresh.now,
              bucketStart: job.quotaBucketStart,
              inputTokenBudget: AI_PROVIDER_INPUT_TOKEN_RESERVATION,
            },
          });
          return fresh.now.getTime() + 5_000;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 1_000,
          timeout: 4_000,
        },
      );
    } catch {
      deny();
    }
  }
}
