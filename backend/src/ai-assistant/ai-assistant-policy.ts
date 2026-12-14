import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { ProjectStatus, Role } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

export async function assertAssistantProjectConsent(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  expectedRevision?: string,
): Promise<string> {
  const rows = await tx.$queryRaw<{
    enabled: boolean;
    revision: string;
  }[]>`
    SELECT "enabled", "revision"
    FROM "AiAssistantProjectPolicy"
    WHERE "organizationId" = ${organizationId}
      AND "projectId" = ${projectId}
    FOR SHARE
  `;

  const policy = rows[0];

  if (
    rows.length !== 1 ||
    !policy?.enabled ||
    (
      expectedRevision !== undefined &&
      policy.revision !== expectedRevision
    )
  ) {
    throw new ForbiddenException(
      'AI assistant project consent required',
    );
  }

  return policy.revision;
}

export async function setAssistantProjectConsent(
  prisma: PrismaService,
  userId: string,
  organizationId: string,
  projectId: string,
  enabled: boolean,
  privacyAcknowledged: boolean,
) {
  if (
    typeof enabled !== 'boolean' ||
    (enabled && privacyAcknowledged !== true)
  ) {
    throw new BadRequestException(
      'External AI processing requires acknowledgement',
    );
  }

  return prisma.$transaction(async tx => {
    const projects = await tx.$queryRaw<{
      status: ProjectStatus;
    }[]>`
      SELECT "status"
      FROM "Project"
      WHERE "id" = ${projectId}
        AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;

    const members = await tx.$queryRaw<{ role: Role }[]>`
      SELECT "role"
      FROM "OrganizationMember"
      WHERE "userId" = ${userId}
        AND "organizationId" = ${organizationId}
      FOR SHARE
    `;

    if (
      projects.length !== 1 ||
      members.length !== 1 ||
      members[0]!.role !== Role.ADMIN
    ) {
      throw new ForbiddenException(
        'AI assistant policy access denied',
      );
    }

    if (
      enabled &&
      projects[0]!.status !== ProjectStatus.ACTIVE
    ) {
      throw new ForbiddenException(
        'AI assistant unavailable for archived projects',
      );
    }

    const revision = randomUUID();

    await tx.$executeRaw`
      INSERT INTO "AiAssistantProjectPolicy" (
        "projectId", "organizationId",
        "enabled", "revision", "updatedAt"
      )
      VALUES (
        ${projectId}, ${organizationId},
        ${enabled}, ${revision}, CURRENT_TIMESTAMP
      )
      ON CONFLICT ("projectId", "organizationId")
      DO UPDATE SET
        "enabled" = EXCLUDED."enabled",
        "revision" = EXCLUDED."revision",
        "updatedAt" = EXCLUDED."updatedAt"
    `;

    if (!enabled) {
      await tx.$executeRaw`
        DELETE FROM "AiAssistantTaskEmbedding"
        WHERE "organizationId" = ${organizationId}
          AND "projectId" = ${projectId}
      `;
    }

    return { enabled, revision };
  }, {
    maxWait: 3_000,
    timeout: 10_000,
  });
}

export async function reserveAssistantProviderUnits(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  units: number,
  kind: 'provider' | 'queue' = 'provider',
): Promise<void> {
  if (
    !Number.isInteger(units) ||
    units < 1 ||
    units > 12
  ) {
    throw new BadRequestException(
      'Invalid AI assistant quota reservation',
    );
  }

  const limits = [
    {
      scope: 'global:minute',
      window: 'minute',
      limit: kind === 'queue' ? 20 : 120,
    },
    {
      scope: 'global:day',
      window: 'day',
      limit: 500,
    },
    {
      scope: `org:${organizationId}`,
      window: 'day',
      limit: 120,
    },
    {
      scope: `user:${organizationId}:${userId}`,
      window: 'day',
      limit: 60,
    },
  ];

  for (const bucket of limits) {
    const rows = await tx.$queryRaw<{ used: number }[]>`
      INSERT INTO "AiAssistantProviderQuota" (
        "scope", "bucketStart", "used"
      )
      VALUES (
        ${kind === 'queue' ? `queue:${bucket.scope}` : bucket.scope},
        date_trunc(
          ${bucket.window}::text,
          timezone('UTC', CURRENT_TIMESTAMP)
        ),
        ${units}::integer
      )
      ON CONFLICT ("scope", "bucketStart")
      DO UPDATE SET
        "used" = "AiAssistantProviderQuota"."used"
          + EXCLUDED."used"
      WHERE "AiAssistantProviderQuota"."used"
          + EXCLUDED."used" <= ${bucket.limit}
      RETURNING "used"
    `;

    if (rows.length !== 1) {
      throw new ConflictException('AI assistant usage limit reached');
    }
  }
}
