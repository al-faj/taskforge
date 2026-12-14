import type { Prisma } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

const PAGE_SIZE = 100;
const MAX_VERIFICATION_AGE_MS = 30 * 60_000;

export interface GitHubTaskContributionSummary {
  taskId: string;
  commits: number;
  openPullRequests: number;
  draftPullRequests: number;
  closedPullRequests: number;
  mergedPullRequests: number;
}

@Injectable()
export class GitHubContributionAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Internal analytics only.
   * The API caller must independently authorize project access.
   * This service must not be exposed directly as a resolver.
   */
  async summarizeProject(
    organizationId: string,
    projectId: string,
    after: string | null = null,
    db: Prisma.TransactionClient = this.prisma,
    verifiedAfter = new Date(Date.now() - MAX_VERIFICATION_AGE_MS),
  ) {
    const rows = await db.$queryRaw<
      GitHubTaskContributionSummary[]
    >`
      WITH scoped_tasks AS (
        SELECT t.id
        FROM "Task" t
        JOIN "Project" p
          ON p.id = t."projectId"
          AND p."organizationId" = t."organizationId"
        WHERE t."organizationId" = ${organizationId}
          AND t."projectId" = ${projectId}
          AND t."deletedAt" IS NULL
          AND p.status = 'ACTIVE'
          AND (
            ${after}::text IS NULL
            OR t.id > ${after}::text
          )
        ORDER BY t.id
        LIMIT ${PAGE_SIZE + 1}
      )
      SELECT
        t.id AS "taskId",
        COUNT(c.id) FILTER (
          WHERE c.kind = 'COMMIT'
        )::int AS "commits",
        COUNT(c.id) FILTER (
          WHERE c.kind = 'PULL_REQUEST'
            AND c.state = 'OPEN'
        )::int AS "openPullRequests",
        COUNT(c.id) FILTER (
          WHERE c.kind = 'PULL_REQUEST'
            AND c.state = 'DRAFT'
        )::int AS "draftPullRequests",
        COUNT(c.id) FILTER (
          WHERE c.kind = 'PULL_REQUEST'
            AND c.state = 'CLOSED'
        )::int AS "closedPullRequests",
        COUNT(c.id) FILTER (
          WHERE c.kind = 'PULL_REQUEST'
            AND c.state = 'MERGED'
        )::int AS "mergedPullRequests"
      FROM scoped_tasks t
      LEFT JOIN "GitHubTaskContribution" l
        ON l."taskId" = t.id
        AND l."organizationId" = ${organizationId}
        AND l."projectId" = ${projectId}
      LEFT JOIN "GitHubContribution" c
        ON c.id = l."contributionId"
        AND c."organizationId" = l."organizationId"
        AND c."repositoryId" = l."repositoryId"
        AND EXISTS (
          SELECT 1
          FROM "GitHubRepository" r
          JOIN "GitHubInstallation" i
            ON i.id = r."installationId"
            AND i."organizationId" = r."organizationId"
          JOIN "GitHubProjectRepository" m
            ON m."repositoryId" = r.id
            AND m."organizationId" = r."organizationId"
            AND m."projectId" = l."projectId"
          WHERE r.id = c."repositoryId"
            AND r."organizationId" = c."organizationId"
            AND r.status = 'ACTIVE'
            AND r."isArchived" = false
            AND i.status = 'ACTIVE'
            AND i."lastVerifiedAt" >= ${verifiedAfter}
            AND NOT EXISTS (
              SELECT 1
              FROM "GitHubWebhookDelivery" d
              WHERE d."installationId" = i.id
                AND d."organizationId" = i."organizationId"
                AND d."eventName" IN (
                  'installation', 'installation_repositories'
                )
                AND (
                  d.status IN ('PENDING', 'PROCESSING')
                  OR (
                    d.status = 'DEAD_LETTER'
                    AND d."connectionGeneration" = i."connectionGeneration"
                  )
                )
            )
        )
      GROUP BY t.id
      ORDER BY t.id
    `;

    const hasMore = rows.length > PAGE_SIZE;
    const items = rows.slice(0, PAGE_SIZE);

    return {
      items,
      hasMore,
      nextCursor: hasMore
        ? items.at(-1)!.taskId
        : null,
    };
  }
}
