import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GitHubContributionAnalyticsService,
} from './github-contribution-analytics.service.js';

const MAX_VERIFICATION_AGE_MS = 30 * 60_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class GitHubAnalyticsApiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly analytics: GitHubContributionAnalyticsService,
  ) {}

  async summarizeProject(
    userId: string,
    organizationId: string,
    projectId: string,
    after: string | null = null,
  ) {
    if (
      !UUID_PATTERN.test(organizationId) ||
      !UUID_PATTERN.test(projectId) ||
      (after !== null && !UUID_PATTERN.test(after))
    ) {
      throw new BadRequestException(
        'Invalid GitHub analytics arguments',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const membership =
        await tx.organizationMember.findFirst({
          where: {
            userId,
            organizationId,
          },
          select: { role: true },
        });

      const deny = () => new ForbiddenException(
        'Insufficient permission to view GitHub analytics',
      );

      if (
        !membership ||
        (
          membership.role !== 'ADMIN' &&
          membership.role !== 'MANAGER'
        )
      ) {
        throw deny();
      }

      const project = await tx.project.findFirst({
        where: {
          id: projectId,
          organizationId,
          status: 'ACTIVE',
        },
        select: { id: true },
      });

      if (!project) throw deny();

      if (membership.role === 'MANAGER') {
        const member = await tx.projectMember.findFirst({
          where: {
            projectId,
            userId,
          },
          select: { userId: true },
        });

        if (!member) throw deny();
      }

      if (
        this.config.get('GITHUB_INTEGRATION_ENABLED') !== 'true' ||
        this.config.get('GITHUB_WEBHOOK_ENABLED') !== 'true'
      ) {
        return {
          availability: 'DISABLED',
          linkedRepositories: 0,
          verifiedRepositories: 0,
          items: [],
          hasMore: false,
          nextCursor: null,
        };
      }

      const verifiedAfter = new Date(
        Date.now() - MAX_VERIFICATION_AGE_MS,
      );

      const rows = await tx.$queryRaw<Array<{
        linked: number;
        verified: number;
      }>>`
        SELECT
          COUNT(*)::int AS linked,
          COUNT(*) FILTER (
            WHERE r.status = 'ACTIVE'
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
          )::int AS verified
        FROM "GitHubProjectRepository" m
        JOIN "GitHubRepository" r
          ON r.id = m."repositoryId"
          AND r."organizationId" = m."organizationId"
        JOIN "GitHubInstallation" i
          ON i.id = r."installationId"
          AND i."organizationId" = r."organizationId"
        WHERE m."organizationId" = ${organizationId}
          AND m."projectId" = ${projectId}
      `;

      const linked = rows[0]?.linked ?? 0;
      const verified = rows[0]?.verified ?? 0;

      const availability =
        linked === 0
          ? 'NOT_LINKED'
          : verified === 0
            ? 'UNAVAILABLE'
            : verified < linked
              ? 'PARTIAL'
              : 'AVAILABLE';

      const page = await this.analytics.summarizeProject(
        organizationId,
        projectId,
        after?.toLowerCase() ?? null,
        tx,
        verifiedAfter,
      );

      return {
        ...page,
        availability,
        linkedRepositories: linked,
        verifiedRepositories: verified,
      };
    }, {
      isolationLevel: 'RepeatableRead',
      maxWait: 5_000,
      timeout: 10_000,
    });
  }
}
