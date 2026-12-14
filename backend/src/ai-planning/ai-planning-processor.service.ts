import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiPlanningDraftStatus,
  AiPlanningJobStatus,
  AiPlanningVersionSource,
  AiQuotaReservationStatus,
  Prisma,
  ProjectStatus,
  Role,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AI_JOB_REQUESTED_EVENT,
  AI_JOB_LEASE_MS,
  AI_N8N_MODEL,
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_MAX_OUTPUT_TOKENS,
  AI_PROVIDER_TIMEOUT_MS,
  isSafePacificDispatchWindow,
} from './ai-planning.constants.js';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';
import { runAiSerializable } from './ai-planning-transaction.js';
import {
  AI_PLANNING_PROVIDER,
  type AiPlanningProvider,
} from './ai-planning-provider.js';
import { validateProviderDocument } from './ai-planning-provider-validation.js';
import type { AiPlanningQueuePayload } from './ai-planning-queue.service.js';
import {
  type PlannerDocument,
  PLANNER_LIMITS,
  PlannerDocumentValidationError,
  validatePlannerDocument,
} from './planner-document.js';

type ExecutionContext = {
  projectStatus: ProjectStatus | null;
  memberRole: Role | null;
  projectMember: boolean;
  draftStatus: 'DRAFT' | 'APPROVED' | null;
  draftVersion: number | null;
  job: Awaited<
    ReturnType<Prisma.TransactionClient['aiPlanningJob']['findUnique']>
  >;
};

type ClaimedJob = {
  id: string;
  organizationId: string;
  action: import('@prisma/client').AiPlanningJobAction;
  requirements: string;
  instruction: string | null;
  baseDocument: PlannerDocument;
  fencingToken: number;
  leaseOwner: string;
};

type ProviderOutcome =
  | {
      ok: true;
      document: PlannerDocument;
      model: string;
      inputTokens: number;
      outputTokens: number;
    }
  | { ok: false; errorCode: string };

@Injectable()
export class AiPlanningProcessorService {
  private readonly logger = new Logger(AiPlanningProcessorService.name);
  private readonly provider: AiPlanningProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly quota: AiPlanningQuotaService,
    @Inject(AI_PLANNING_PROVIDER) provider: AiPlanningProvider,
    @Optional() private readonly config?: ConfigService,
  ) {
    this.provider = provider;
  }

  private async lockContext(
    tx: Prisma.TransactionClient,
    jobId: string,
    organizationId: string,
  ): Promise<ExecutionContext | null> {
    const candidate = await tx.aiPlanningJob.findFirst({
      where: { id: jobId, organizationId },
      select: {
        projectId: true,
        draftId: true,
        requestedById: true,
      },
    });
    if (!candidate) return null;

    const projects = await tx.$queryRaw<{ status: ProjectStatus }[]>`
      SELECT "status" FROM "Project"
      WHERE "id" = ${candidate.projectId}
        AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;
    const memberships = await tx.$queryRaw<{ role: Role }[]>`
      SELECT "role" FROM "OrganizationMember"
      WHERE "userId" = ${candidate.requestedById}
        AND "organizationId" = ${organizationId}
      FOR SHARE
    `;
    let projectMember = false;
    if (memberships[0]?.role === Role.MANAGER) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ProjectMember"
        WHERE "projectId" = ${candidate.projectId}
          AND "organizationId" = ${organizationId}
          AND "userId" = ${candidate.requestedById}
        FOR SHARE
      `;
      projectMember = rows.length === 1;
    }
    const drafts = await tx.$queryRaw<
      {
        status: 'DRAFT' | 'APPROVED';
        currentVersion: number;
      }[]
    >`
      SELECT "status", "currentVersion" FROM "AiPlanningDraft"
      WHERE "id" = ${candidate.draftId}
        AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT "id" FROM "AiPlanningJob"
      WHERE "id" = ${jobId} AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;
    const job = await tx.aiPlanningJob.findUnique({ where: { id: jobId } });
    return {
      projectStatus: projects[0]?.status ?? null,
      memberRole: memberships[0]?.role ?? null,
      projectMember,
      draftStatus: drafts[0]?.status ?? null,
      draftVersion: drafts[0]?.currentVersion ?? null,
      job,
    };
  }

  private authorized(context: ExecutionContext): boolean {
    return (
      context.projectStatus === ProjectStatus.ACTIVE &&
      context.memberRole !== null &&
      context.memberRole !== Role.EMPLOYEE &&
      (context.memberRole !== Role.MANAGER || context.projectMember)
    );
  }

  private async terminalBeforeAttempt(
    tx: Prisma.TransactionClient,
    context: ExecutionContext,
    status: AiPlanningJobStatus,
    errorCode: string | null,
  ): Promise<void> {
    const job = context.job;
    if (!job) return;
    const now = new Date();
    await tx.aiPlanningJob.update({
      where: { id: job.id },
      data: {
        status,
        errorCode,
        completedAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
      },
    });
    await this.quota.finish(tx, job, 'release');
  }

  private async claim(
    payload: AiPlanningQueuePayload,
  ): Promise<ClaimedJob | null> {
    return runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(
        tx,
        payload.jobId,
        payload.organizationId,
      );
      const job = context?.job;
      if (!context || !job) return null;
      if (
        ![
          AiPlanningJobStatus.PENDING,
          AiPlanningJobStatus.QUEUED,
          AiPlanningJobStatus.RUNNING,
        ].some((status) => status === job.status)
      ) {
        return null;
      }

      if (job.providerAttemptedAt) {
        if (job.leaseExpiresAt && job.leaseExpiresAt.getTime() > Date.now()) {
          return null;
        }
        await tx.aiPlanningJob.update({
          where: { id: job.id },
          data: {
            status: job.cancelRequestedAt
              ? AiPlanningJobStatus.CANCELLED
              : AiPlanningJobStatus.FAILED,
            errorCode: job.cancelRequestedAt
              ? null
              : 'PROVIDER_OUTCOME_UNCERTAIN',
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        await this.quota.finish(tx, job, 'settle');
        return null;
      }

      if (job.cancelRequestedAt && !job.providerAttemptedAt) {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.CANCELLED,
          null,
        );
        return null;
      }
      if (!this.authorized(context)) {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.STALE,
          'AUTHORIZATION_CHANGED',
        );
        return null;
      }
      if (
        context.draftStatus !== AiPlanningDraftStatus.DRAFT ||
        context.draftVersion !== job.baseVersion
      ) {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.STALE,
          'DRAFT_VERSION_CHANGED',
        );
        return null;
      }
      if (
        job.status === AiPlanningJobStatus.RUNNING &&
        job.leaseExpiresAt &&
        job.leaseExpiresAt.getTime() > Date.now()
      ) {
        return null;
      }

      const version = await tx.aiPlanningDraftVersion.findUnique({
        where: {
          draftId_version: { draftId: job.draftId, version: job.baseVersion },
        },
        select: { document: true },
      });
      if (!version) {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.FAILED,
          'BASE_VERSION_UNAVAILABLE',
        );
        return null;
      }

      let baseDocument: PlannerDocument;
      try {
        baseDocument = validatePlannerDocument(version.document);
      } catch {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.FAILED,
          'BASE_DOCUMENT_INVALID',
        );
        return null;
      }
      const leaseOwner = randomUUID();
      const fencingToken = job.fencingToken + 1;
      const now = new Date();
      await tx.aiPlanningJob.update({
        where: { id: job.id },
        data: {
          status: AiPlanningJobStatus.RUNNING,
          startedAt: job.startedAt ?? now,
          leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + AI_JOB_LEASE_MS),
          fencingToken,
          errorCode: null,
        },
      });
      const draft = await tx.aiPlanningDraft.findUniqueOrThrow({
        where: { id: job.draftId },
        select: { requirements: true },
      });
      return {
        id: job.id,
        organizationId: job.organizationId,
        action: job.action,
        requirements: draft.requirements,
        instruction: job.instruction,
        baseDocument,
        fencingToken,
        leaseOwner,
      };
    });
  }

  private async markProviderAttempt(claim: ClaimedJob): Promise<boolean> {
    return runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(
        tx,
        claim.id,
        claim.organizationId,
      );
      const job = context?.job;

      if (
        !context ||
        !job ||
        job.status !== AiPlanningJobStatus.RUNNING ||
        job.leaseOwner !== claim.leaseOwner ||
        job.fencingToken !== claim.fencingToken ||
        job.providerAttemptedAt !== null ||
        job.reservationStatus !== AiQuotaReservationStatus.RESERVED ||
        !job.leaseExpiresAt ||
        job.leaseExpiresAt.getTime() <= Date.now()
      ) {
        return false;
      }

      if (job.cancelRequestedAt) {
        await this.terminalBeforeAttempt(
          tx, context, AiPlanningJobStatus.CANCELLED, null,
        );
        return false;
      }

      if (
        !this.authorized(context) ||
        context.draftStatus !== AiPlanningDraftStatus.DRAFT ||
        context.draftVersion !== job.baseVersion
      ) {
        await this.terminalBeforeAttempt(
          tx, context, AiPlanningJobStatus.STALE, 'DRAFT_OR_ACCESS_CHANGED',
        );
        return false;
      }

      const configuredProvider =
        this.config?.get<string>('AI_PLANNER_PROVIDER') ?? 'mock';

      if (job.provider !== configuredProvider) {
        await this.terminalBeforeAttempt(
          tx, context, AiPlanningJobStatus.FAILED, 'PROVIDER_MODE_CHANGED',
        );
        return false;
      }

      if (
        configuredProvider === 'n8n' &&
        !isSafePacificDispatchWindow(job.quotaBucketStart)
      ) {
        await this.terminalBeforeAttempt(
          tx, context, AiPlanningJobStatus.FAILED, 'DAILY_QUOTA_WINDOW_EXPIRED',
        );
        return false;
      }

      const changed = await tx.aiPlanningJob.updateMany({
        where: {
          id: claim.id,
          organizationId: claim.organizationId,
          status: AiPlanningJobStatus.RUNNING,
          leaseOwner: claim.leaseOwner,
          fencingToken: claim.fencingToken,
          providerAttemptedAt: null,
          cancelRequestedAt: null,
          leaseExpiresAt: { gt: new Date() },
        },
        data: { providerAttemptedAt: new Date() },
      });

      return changed.count === 1;
    });
  }

  private async callProvider(claim: ClaimedJob): Promise<ProviderOutcome> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        this.provider.execute(
          {
            action: claim.action,
            requirements: claim.requirements,
            instruction: claim.instruction,
            baseDocument: claim.baseDocument,
          },
          controller.signal,
          claim.id,
        ),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('AI provider timeout'));
          }, AI_PROVIDER_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
      if (
        !Number.isInteger(result.inputTokens) ||
        result.inputTokens < 0 ||
        result.inputTokens > (this.config?.get<string>('AI_PLANNER_PROVIDER') === 'n8n' ? AI_PROVIDER_INPUT_TOKEN_RESERVATION : 1_000_000) ||
        !Number.isInteger(result.outputTokens) ||
        result.outputTokens < 0 ||
        result.outputTokens > (this.config?.get<string>('AI_PLANNER_PROVIDER') === 'n8n' ? AI_PROVIDER_MAX_OUTPUT_TOKENS : 1_000_000) ||
        typeof result.model !== 'string' ||
        result.model.length < 1 ||
        result.model.length > 100
      ) {
        return { ok: false, errorCode: 'PROVIDER_OUTPUT_INVALID' };
      }
      try {
        const document = validateProviderDocument(
          claim.action,
          claim.baseDocument,
          result.document,
        );
        if (this.config?.get<string>('AI_PLANNER_PROVIDER') === 'n8n' && (document.tasks.length === 0 || result.model !== AI_N8N_MODEL)) {
          return { ok: false, errorCode: 'PROVIDER_OUTPUT_INVALID' };
        }
        return {
          ok: true,
          document,
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        };
      } catch (error) {
        this.logger.warn({
          event: 'ai_planner.provider.output_rejected',
          message: 'AI provider document validation failed',
          job_id: claim.id,
          reason_code:
            error instanceof PlannerDocumentValidationError
              ? error.reason
              : 'PROVIDER_DOCUMENT_VALIDATION_FAILED',
        });
        return { ok: false, errorCode: 'PROVIDER_OUTPUT_INVALID' };
      }
    } catch (error) {
      return {
        ok: false,
        errorCode:
          error instanceof Error && error.message === 'AI provider timeout'
            ? 'PROVIDER_TIMEOUT'
            : 'PROVIDER_FAILED',
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async finalize(
    claim: ClaimedJob,
    outcome: ProviderOutcome,
  ): Promise<void> {
    await runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(
        tx,
        claim.id,
        claim.organizationId,
      );
      const job = context?.job;
      if (
        !context ||
        !job ||
        job.status !== AiPlanningJobStatus.RUNNING ||
        job.leaseOwner !== claim.leaseOwner ||
        job.fencingToken !== claim.fencingToken
      ) {
        return;
      }

      const now = new Date();
      let status: AiPlanningJobStatus;
      let errorCode: string | null = null;
      let resultVersion: number | null = null;

      if (job.cancelRequestedAt) {
        status = AiPlanningJobStatus.CANCELLED;
      } else if (
        !this.authorized(context) ||
        context.draftStatus !== AiPlanningDraftStatus.DRAFT ||
        context.draftVersion !== job.baseVersion
      ) {
        status = AiPlanningJobStatus.STALE;
        errorCode = 'DRAFT_OR_ACCESS_CHANGED';
      } else if (!outcome.ok) {
        status = AiPlanningJobStatus.FAILED;
        errorCode = outcome.errorCode;
      } else {
        resultVersion = job.baseVersion + 1;
        const changed = await tx.aiPlanningDraft.updateMany({
          where: {
            id: job.draftId,
            organizationId: job.organizationId,
            status: AiPlanningDraftStatus.DRAFT,
            currentVersion: job.baseVersion,
          },
          data: { currentVersion: resultVersion },
        });
        if (changed.count !== 1) {
          status = AiPlanningJobStatus.STALE;
          errorCode = 'DRAFT_VERSION_CHANGED';
          resultVersion = null;
        } else {
          await tx.aiPlanningDraftVersion.create({
            data: {
              draftId: job.draftId,
              organizationId: job.organizationId,
              version: resultVersion,
              source:
                job.action === 'GENERATE' || job.action === 'REGENERATE'
                  ? AiPlanningVersionSource.AI_GENERATED
                  : AiPlanningVersionSource.AI_REFINED,
              document: outcome.document as unknown as Prisma.InputJsonValue,
              createdById: job.requestedById,
            },
          });
          status = AiPlanningJobStatus.SUCCEEDED;
        }
      }

      const inputTokens = outcome.ok ? outcome.inputTokens : 0;
      const outputTokens = outcome.ok ? outcome.outputTokens : 0;
      await tx.aiPlanningJob.update({
        where: { id: job.id },
        data: {
          status,
          resultVersion,
          errorCode,
          model: outcome.ok ? outcome.model : null,
          inputTokens,
          outputTokens,
          providerFinishedAt: now,
          completedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
      await this.quota.finish(
        tx,
        job,
        'settle',
        inputTokens,
        outputTokens,
      );

      if (
        status === AiPlanningJobStatus.SUCCEEDED &&
        resultVersion !== null
      ) {
        await tx.aiPlanningDraftVersion.deleteMany({
          where: {
            draftId: job.draftId,
            organizationId: job.organizationId,
            version: {
              lte: resultVersion - PLANNER_LIMITS.retainedVersions,
            },
          },
        });
      }
    });
  }

  async process(payload: AiPlanningQueuePayload): Promise<void> {
    const claim = await this.claim(payload);
    if (!claim) return;
    if (!(await this.markProviderAttempt(claim))) return;
    const outcome = await this.callProvider(claim);
    await this.finalize(claim, outcome);
    this.logger.log({
      event: 'ai_planner.job.finished',
      message: 'AI planner job attempt finished',
      job_id: claim.id,
    });
  }

  async recoverExpired(jobId: string, organizationId: string): Promise<void> {
    await runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(tx, jobId, organizationId);
      const job = context?.job;
      if (
        !context ||
        !job ||
        job.status !== AiPlanningJobStatus.RUNNING ||
        !job.leaseExpiresAt ||
        job.leaseExpiresAt.getTime() > Date.now()
      ) {
        return;
      }

      if (job.providerAttemptedAt) {
        await tx.aiPlanningJob.update({
          where: { id: job.id },
          data: {
            status: job.cancelRequestedAt
              ? AiPlanningJobStatus.CANCELLED
              : AiPlanningJobStatus.FAILED,
            errorCode: job.cancelRequestedAt
              ? null
              : 'PROVIDER_OUTCOME_UNCERTAIN',
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        await this.quota.finish(tx, job, 'settle');
        return;
      }

      if (job.cancelRequestedAt) {
        await this.terminalBeforeAttempt(
          tx,
          context,
          AiPlanningJobStatus.CANCELLED,
          null,
        );
        return;
      }

      await tx.aiPlanningJob.update({
        where: { id: job.id },
        data: {
          status: AiPlanningJobStatus.PENDING,
          leaseOwner: null,
          leaseExpiresAt: null,
          errorCode: null,
        },
      });
      await tx.outboxEvent.create({
        data: {
          eventType: AI_JOB_REQUESTED_EVENT,
          payload: { jobId: job.id, organizationId: job.organizationId },
        },
      });
    });
  }

  async failPublication(jobId: string, organizationId: string): Promise<void> {
    await runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(tx, jobId, organizationId);
      const job = context?.job;
      if (
        !context ||
        !job ||
        ![AiPlanningJobStatus.PENDING, AiPlanningJobStatus.QUEUED].some(
          (status) => status === job.status,
        ) ||
        job.providerAttemptedAt
      ) {
        return;
      }
      await this.terminalBeforeAttempt(
        tx,
        context,
        AiPlanningJobStatus.FAILED,
        'QUEUE_PUBLICATION_EXHAUSTED',
      );
    });
  }

  async repairTerminalReservation(
    jobId: string,
    organizationId: string,
  ): Promise<void> {
    await runAiSerializable(this.prisma, async (tx) => {
      const context = await this.lockContext(tx, jobId, organizationId);
      const job = context?.job;
      if (
        !job ||
        job.reservationStatus !== AiQuotaReservationStatus.RESERVED ||
        [
          AiPlanningJobStatus.PENDING,
          AiPlanningJobStatus.QUEUED,
          AiPlanningJobStatus.RUNNING,
        ].some((status) => status === job.status)
      ) {
        return;
      }
      await this.quota.finish(
        tx,
        job,
        job.providerAttemptedAt ? 'settle' : 'release',
        job.inputTokens ?? 0,
        job.outputTokens ?? 0,
      );
    });
  }
}
