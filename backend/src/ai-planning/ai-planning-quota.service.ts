import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiQuotaReservationStatus,
  AiUsageScope,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  AI_DEFAULT_GLOBAL_DAILY_LIMIT,
  AI_GLOBAL_SCOPE_ID,
  AI_ORGANIZATION_DAILY_LIMIT,
  AI_USER_DAILY_LIMIT,
} from './ai-planning.constants.js';

type QuotaIdentity = {
  organizationId: string;
  requestedById: string;
  quotaBucketStart: Date;
};

type LockedBucket = {
  scope: AiUsageScope;
  scopeId: string;
  usedRequests: number;
  reservedRequests: number;
};

@Injectable()
export class AiPlanningQuotaService {
  constructor(private readonly config: ConfigService) {}

  private globalLimit(): number {
    return Number(
      this.config.get<string>('AI_PLANNER_GLOBAL_DAILY_LIMIT') ??
        AI_DEFAULT_GLOBAL_DAILY_LIMIT,
    );
  }

  private identities(userId: string, organizationId: string) {
    return [
      { scope: AiUsageScope.USER, scopeId: userId, limit: AI_USER_DAILY_LIMIT },
      {
        scope: AiUsageScope.ORGANIZATION,
        scopeId: organizationId,
        limit: AI_ORGANIZATION_DAILY_LIMIT,
      },
      {
        scope: AiUsageScope.GLOBAL,
        scopeId: AI_GLOBAL_SCOPE_ID,
        limit: this.globalLimit(),
      },
    ] as const;
  }

  private async lockBuckets(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    bucketStart: Date,
  ): Promise<LockedBucket[]> {
    for (const identity of this.identities(userId, organizationId)) {
      await tx.$executeRaw`
        INSERT INTO "AiUsageBucket"
          ("scope", "scopeId", "bucketStart", "updatedAt")
        VALUES (
          ${identity.scope}::"AiUsageScope",
          ${identity.scopeId},
          ${bucketStart},
          NOW()
        )
        ON CONFLICT ("scope", "scopeId", "bucketStart") DO NOTHING
      `;
    }

    return tx.$queryRaw<LockedBucket[]>(Prisma.sql`
      SELECT "scope", "scopeId", "usedRequests", "reservedRequests"
      FROM "AiUsageBucket"
      WHERE "bucketStart" = ${bucketStart}
        AND (
          ("scope" = 'USER' AND "scopeId" = ${userId})
          OR ("scope" = 'ORGANIZATION' AND "scopeId" = ${organizationId})
          OR ("scope" = 'GLOBAL' AND "scopeId" = ${AI_GLOBAL_SCOPE_ID})
        )
      ORDER BY CASE "scope"
        WHEN 'USER' THEN 1
        WHEN 'ORGANIZATION' THEN 2
        WHEN 'GLOBAL' THEN 3
      END
      FOR UPDATE
    `);
  }

  async reserve(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    bucketStart: Date,
  ): Promise<void> {
    const locked = await this.lockBuckets(
      tx,
      userId,
      organizationId,
      bucketStart,
    );

    for (const identity of this.identities(userId, organizationId)) {
      const bucket = locked.find(
        (entry) =>
          entry.scope === identity.scope && entry.scopeId === identity.scopeId,
      );
      if (!bucket || bucket.usedRequests + bucket.reservedRequests >= identity.limit) {
        if (identity.scope === AiUsageScope.USER) {
          throw new ConflictException('AI planner user daily limit reached');
        }
        if (identity.scope === AiUsageScope.ORGANIZATION) {
          throw new ConflictException(
            'AI planner organization daily limit reached',
          );
        }
        throw new ConflictException('AI planner global daily limit reached');
      }
    }

    for (const identity of this.identities(userId, organizationId)) {
      await tx.aiUsageBucket.update({
        where: {
          scope_scopeId_bucketStart: {
            scope: identity.scope,
            scopeId: identity.scopeId,
            bucketStart,
          },
        },
        data: {
          reservedRequests: { increment: 1 },
          inFlight: { increment: 1 },
        },
      });
    }
  }

  async finish(
    tx: Prisma.TransactionClient,
    job: QuotaIdentity & { id: string; reservationStatus: AiQuotaReservationStatus },
    outcome: 'settle' | 'release',
    inputTokens = 0,
    outputTokens = 0,
  ): Promise<boolean> {
    if (job.reservationStatus !== AiQuotaReservationStatus.RESERVED) return false;

    await this.lockBuckets(
      tx,
      job.requestedById,
      job.organizationId,
      job.quotaBucketStart,
    );

    for (const identity of this.identities(job.requestedById, job.organizationId)) {
      const changed = await tx.aiUsageBucket.updateMany({
        where: {
          scope: identity.scope,
          scopeId: identity.scopeId,
          bucketStart: job.quotaBucketStart,
          reservedRequests: { gte: 1 },
          inFlight: { gte: 1 },
        },
        data: {
          reservedRequests: { decrement: 1 },
          inFlight: { decrement: 1 },
          ...(outcome === 'settle'
            ? {
                usedRequests: { increment: 1 },
                inputTokens: { increment: inputTokens },
                outputTokens: { increment: outputTokens },
              }
            : {}),
        },
      });
      if (changed.count !== 1) {
        throw new Error('AI quota reservation invariant violated');
      }
    }

    const updated = await tx.aiPlanningJob.updateMany({
      where: {
        id: job.id,
        reservationStatus: AiQuotaReservationStatus.RESERVED,
      },
      data: {
        reservationStatus:
          outcome === 'settle'
            ? AiQuotaReservationStatus.SETTLED
            : AiQuotaReservationStatus.RELEASED,
      },
    });
    if (updated.count !== 1) {
      throw new Error('AI quota reservation was already finalized');
    }
    return true;
  }

  async usage(
    prisma: PrismaService,
    userId: string,
    organizationId: string,
    bucketStart: Date,
  ) {
    const rows = await prisma.aiUsageBucket.findMany({
      where: {
        bucketStart,
        OR: this.identities(userId, organizationId).map(({ scope, scopeId }) => ({
          scope,
          scopeId,
        })),
      },
      select: {
        scope: true,
        usedRequests: true,
        reservedRequests: true,
        inFlight: true,
        inputTokens: true,
        outputTokens: true,
      },
    });

    return this.identities(userId, organizationId).map((identity) => {
      const row = rows.find(({ scope }) => scope === identity.scope);
      return {
        scope: identity.scope,
        limit: identity.limit,
        usedRequests: row?.usedRequests ?? 0,
        reservedRequests: row?.reservedRequests ?? 0,
        inFlight: row?.inFlight ?? 0,
        inputTokens: row?.inputTokens ?? 0,
        outputTokens: row?.outputTokens ?? 0,
        bucketStart,
      };
    });
  }
}
