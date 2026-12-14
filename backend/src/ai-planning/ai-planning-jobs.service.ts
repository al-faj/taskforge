import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiPlanningDraftStatus,
  AiPlanningJobAction,
  AiPlanningJobStatus,
  AiUsageScope,
  Prisma,
} from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { containsUnsupportedControlCharacters } from '../common/validation/input-validation.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  assertAiPlanningAccess,
  assertLockedAiPlanningAccess,
} from './ai-planning-access.js';
import {
  ACTIVE_AI_JOB_STATUSES,
  AI_JOB_REQUESTED_EVENT,
  pacificBucketStart,
  isN8nEnabled,
  utcBucketStart,
} from './ai-planning.constants.js';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';
import { runAiSerializable } from './ai-planning-transaction.js';
import type {
  AiPlanningUsageInput,
  ListAiPlanningJobsInput,
  RequestAiPlanningJobInput,
} from './dto/ai-planning.input.js';
import {
  validatePlannerDocument,
  validateRefinementInstruction,
} from './planner-document.js';
import { assertConfiguredProviderInput } from './ai-planning-webhook-security.js';

const JOB_VIEW_SELECT = {
  id: true,
  organizationId: true,
  projectId: true,
  draftId: true,
  requestedById: true,
  action: true,
  status: true,
  reservationStatus: true,
  baseVersion: true,
  resultVersion: true,
  errorCode: true,
  cancelRequestedAt: true,
  startedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class AiPlanningJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly quota: AiPlanningQuotaService,
  ) {}

  private assertEnabled(): void {
    const mode = this.config.get<string>('AI_PLANNER_PROVIDER');
    const environment = this.config.get<string>('NODE_ENV');
    if (
      (mode !== 'mock' || environment === 'production') &&
      !isN8nEnabled(
        mode,
        environment,
        this.config.get<string>('AI_N8N_PRODUCTION_ENABLED'),
      )
    ) {
      throw new NotFoundException('AI Project Planner is disabled');
    }
  }

  private idempotencyKey(value: string): string {
    const key = value.trim();
    if (
      key === '' ||
      key.length > 128 ||
      containsUnsupportedControlCharacters(key)
    ) {
      throw new BadRequestException('Invalid AI planning idempotency key');
    }
    return key;
  }

  private instruction(
    action: AiPlanningJobAction,
    value?: string,
  ): string | null {
    if (action === AiPlanningJobAction.GENERATE) {
      if (value === undefined || value.trim() === '') return null;
      return validateRefinementInstruction(value);
    }
    if (value === undefined) {
      throw new BadRequestException('A refinement instruction is required');
    }
    return validateRefinementInstruction(value);
  }

  private requestHash(input: {
    userId: string;
    organizationId: string;
    draftId: string;
    expectedVersion: number;
    action: AiPlanningJobAction;
    instruction: string | null;
  }): string {
    return createHash('sha256').update(JSON.stringify(input)).digest('hex');
  }

  private assertMatchingRequest(
    existing: { requestHash: string },
    requestHash: string,
  ): void {
    if (existing.requestHash !== requestHash) {
      throw new ConflictException(
        'AI planning idempotency key was used with a different request',
      );
    }
  }

  async request(userId: string, input: RequestAiPlanningJobInput) {
    this.assertEnabled();

    if (input.privacyAcknowledged !== true) {
      throw new BadRequestException(
        'AI planning privacy acknowledgement is required',
      );
    }

    const idempotencyKey = this.idempotencyKey(input.idempotencyKey);
    const instruction = this.instruction(input.action, input.instruction);
    const requestHash = this.requestHash({
      userId,
      organizationId: input.organizationId,
      draftId: input.draftId,
      expectedVersion: input.expectedVersion,
      action: input.action,
      instruction,
    });

    try {
      return await runAiSerializable(this.prisma, async (tx) => {
        const candidate = await tx.aiPlanningDraft.findFirst({
          where: { id: input.draftId, organizationId: input.organizationId },
          select: { projectId: true, requirements: true },
        });
        if (!candidate) throw new NotFoundException('Planning draft not found');

        await assertLockedAiPlanningAccess(
          tx,
          userId,
          input.organizationId,
          candidate.projectId,
        );
        const lockedDraft = await tx.$queryRaw<
          {
            id: string;
            status: AiPlanningDraftStatus;
            currentVersion: number;
          }[]
        >`
          SELECT "id", "status", "currentVersion"
          FROM "AiPlanningDraft"
          WHERE "id" = ${input.draftId}
            AND "organizationId" = ${input.organizationId}
          FOR UPDATE
        `;
        const draft = lockedDraft[0];
        if (!draft) throw new NotFoundException('Planning draft not found');

        const existing = await tx.aiPlanningJob.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: input.organizationId,
              idempotencyKey,
            },
          },
          select: { ...JOB_VIEW_SELECT, requestHash: true },
        });
        if (existing) {
          this.assertMatchingRequest(existing, requestHash);
          const { requestHash: _requestHash, ...view } = existing;
          return view;
        }

        if (draft.status !== AiPlanningDraftStatus.DRAFT) {
          throw new ConflictException(
            'Approved planning drafts cannot be changed',
          );
        }
        if (draft.currentVersion !== input.expectedVersion) {
          throw new ConflictException(
            'Planning draft version changed; refresh and try again',
          );
        }

        const active = await tx.aiPlanningJob.findFirst({
          where: {
            organizationId: input.organizationId,
            status: { in: [...ACTIVE_AI_JOB_STATUSES] },
          },
          select: { id: true },
        });
        if (active) {
          throw new ConflictException(
            'Organization already has an active AI planning job',
          );
        }

        const version = await tx.aiPlanningDraftVersion.findUnique({
          where: {
            draftId_version: {
              draftId: input.draftId,
              version: input.expectedVersion,
            },
          },
          select: { document: true },
        });
        if (!version)
          throw new ConflictException('Planning draft version is unavailable');
        const baseDocument = validatePlannerDocument(version.document);
        const providerMode =
          this.config.get<string>('AI_PLANNER_PROVIDER') ?? 'disabled';
        if (providerMode === 'n8n') {
          try {
            assertConfiguredProviderInput(
              {
                action: input.action,
                requirements: candidate.requirements,
                instruction,
                baseDocument,
              },
              this.config.get<string>('AI_N8N_GENERAL_PLANNING') === 'true',
            );
          } catch {
            if (this.config.get<string>('AI_N8N_GENERAL_PLANNING') === 'true') {
              throw new BadRequestException(
                'Invalid or oversized AI planning context',
              );
            }
            throw new BadRequestException(
              'Real AI provider accepts only the approved synthetic demonstration',
            );
          }
        }
        const contextHash = createHash('sha256')
          .update(JSON.stringify(baseDocument))
          .digest('hex');
        const bucketStart =
          providerMode === 'n8n' ? pacificBucketStart() : utcBucketStart();
        await this.quota.reserve(tx, userId, input.organizationId, bucketStart);

        const jobId = randomUUID();
        const job = await tx.aiPlanningJob.create({
          data: {
            id: jobId,
            organizationId: input.organizationId,
            projectId: candidate.projectId,
            draftId: input.draftId,
            requestedById: userId,
            action: input.action,
            baseVersion: input.expectedVersion,
            idempotencyKey,
            requestHash,
            instruction,
            contextHash,
            provider: providerMode,
            reservationId: randomUUID(),
            quotaBucketStart: bucketStart,
          },
          select: JOB_VIEW_SELECT,
        });
        await tx.outboxEvent.create({
          data: {
            eventType: AI_JOB_REQUESTED_EVENT,
            payload: {
              jobId,
              organizationId: input.organizationId,
            },
          },
        });
        return job;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.aiPlanningJob.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: input.organizationId,
              idempotencyKey,
            },
          },
          select: { ...JOB_VIEW_SELECT, requestHash: true },
        });
        if (existing) {
          await assertAiPlanningAccess(
            this.prisma,
            userId,
            input.organizationId,
            existing.projectId,
          );
          this.assertMatchingRequest(existing, requestHash);
          const { requestHash: _requestHash, ...view } = existing;
          return view;
        }
        throw new ConflictException(
          'Organization already has an active AI planning job',
        );
      }
      throw error;
    }
  }

  async get(userId: string, organizationId: string, jobId: string) {
    this.assertEnabled();
    const job = await this.prisma.aiPlanningJob.findFirst({
      where: { id: jobId, organizationId },
      select: JOB_VIEW_SELECT,
    });
    if (!job) throw new NotFoundException('AI planning job not found');
    await assertAiPlanningAccess(
      this.prisma,
      userId,
      organizationId,
      job.projectId,
    );
    return job;
  }

  async list(userId: string, input: ListAiPlanningJobsInput) {
    this.assertEnabled();
    const first = input.first ?? 20;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new BadRequestException('Invalid AI planning job page size');
    }
    await assertAiPlanningAccess(
      this.prisma,
      userId,
      input.organizationId,
      input.projectId,
    );
    return this.prisma.aiPlanningJob.findMany({
      where: {
        organizationId: input.organizationId,
        projectId: input.projectId,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: first,
      select: JOB_VIEW_SELECT,
    });
  }

  async cancel(userId: string, organizationId: string, jobId: string) {
    this.assertEnabled();
    return runAiSerializable(this.prisma, async (tx) => {
      const candidate = await tx.aiPlanningJob.findFirst({
        where: { id: jobId, organizationId },
        select: { projectId: true, draftId: true },
      });
      if (!candidate) throw new NotFoundException('AI planning job not found');
      await assertLockedAiPlanningAccess(
        tx,
        userId,
        organizationId,
        candidate.projectId,
      );
      await tx.$queryRaw`
        SELECT "id" FROM "AiPlanningDraft"
        WHERE "id" = ${candidate.draftId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id" FROM "AiPlanningJob"
        WHERE "id" = ${jobId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      const job = await tx.aiPlanningJob.findFirst({
        where: { id: jobId, organizationId },
      });
      if (!job) throw new NotFoundException('AI planning job not found');
      if (!ACTIVE_AI_JOB_STATUSES.includes(job.status as never)) {
        return tx.aiPlanningJob.findUniqueOrThrow({
          where: { id: job.id },
          select: JOB_VIEW_SELECT,
        });
      }

      const now = new Date();
      if (job.providerAttemptedAt === null) {
        await tx.aiPlanningJob.update({
          where: { id: job.id },
          data: {
            status: AiPlanningJobStatus.CANCELLED,
            cancelRequestedAt: now,
            completedAt: now,
            leaseOwner: null,
            leaseExpiresAt: null,
            errorCode: null,
          },
        });
        await this.quota.finish(tx, job, 'release');
      } else {
        await tx.aiPlanningJob.update({
          where: { id: job.id },
          data: { cancelRequestedAt: now },
        });
      }
      return tx.aiPlanningJob.findUniqueOrThrow({
        where: { id: job.id },
        select: JOB_VIEW_SELECT,
      });
    });
  }

  async usage(userId: string, input: AiPlanningUsageInput) {
    this.assertEnabled();
    await assertAiPlanningAccess(
      this.prisma,
      userId,
      input.organizationId,
      input.projectId,
    );
    const usage = await this.quota.usage(
      this.prisma,
      userId,
      input.organizationId,
      this.config.get<string>('AI_PLANNER_PROVIDER') === 'n8n'
        ? pacificBucketStart()
        : utcBucketStart(),
    );

    return usage.filter(({ scope }) => scope !== AiUsageScope.GLOBAL);
  }
}
