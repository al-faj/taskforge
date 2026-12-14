import { permissionsMatch } from './github-permissions.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GitHubApiClient,
  GitHubApiError,
  type GitHubInstallationSnapshot,
} from './github-api.client.js';
import { GitHubSecurityService } from './github-security.service.js';
import { revokeGitHubInstallation } from './github-installation-revocation.js';

type ReconciliationResult =
  'verified' | 'revoked' | 'skipped' | 'stale' | 'unavailable';


// Longer than the bounded worst-case provider request sequence. A crashed
// worker's claim becomes recoverable without allowing healthy replicas to
// verify the same installation concurrently.
const RECONCILIATION_LEASE_MS = 5 * 60_000;


@Injectable()
export class GitHubReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: GitHubSecurityService,
    private readonly github: GitHubApiClient,
  ) {}

  async reconcile(
    organizationId: string,
    installationId: string,
  ): Promise<ReconciliationResult> {
    if (!this.security.isEnabled()) {
      return 'skipped';
    }

    const scope = {
      id: installationId,
      organizationId,
      status: 'ACTIVE' as const,
    };

    const reconciliationToken = randomUUID();
    const claimedAt = new Date();
    const claimed = await this.prisma.gitHubInstallation.updateMany({
      where: {
        ...scope,
        OR: [
          { reconciliationToken: null },
          {
            reconciliationLockedAt: {
              lt: new Date(claimedAt.getTime() - RECONCILIATION_LEASE_MS),
            },
          },
        ],
      },
      data: {
        reconciliationToken,
        reconciliationLockedAt: claimedAt,
      },
    });

    if (claimed.count !== 1) return 'skipped';

    try {
      const current = await this.prisma.gitHubInstallation.findFirst({
        where: { ...scope, reconciliationToken },
      });

      if (!current) return 'skipped';

      const snapshotVersion = current.updatedAt.getTime();

      let revokeAll = false;
      let availableIds: string[] = [];
      let remote: GitHubInstallationSnapshot | undefined;

      // All external requests occur outside database transactions.
      try {
        const jwt = this.security.createAppJwt();

        try {
          remote = await this.github.getAppInstallation(
            jwt,
            current.githubInstallationId,
          );
        } catch (error) {
          if (
            error instanceof GitHubApiError &&
            error.code === 'REJECTED' &&
            error.httpStatus === 404
          ) {
            // The installation is inaccessible to the configured app.
            revokeAll = true;
          } else {
            throw error;
          }
        }

        if (remote) {
          const expectedType =
            current.accountType === 'USER' ? 'User' : 'Organization';

          const expectedSelection =
            current.repositorySelection === 'ALL' ? 'all' : 'selected';

          revokeAll =
            remote.id !== current.githubInstallationId ||
            remote.appId !== current.githubAppId ||
            remote.appId !== this.config.get('GITHUB_APP_ID') ||
            remote.account.id !== current.githubAccountId ||
            remote.account.type !== expectedType ||
            remote.suspendedAt !== null ||
            remote.repositorySelection !== expectedSelection ||
            !permissionsMatch(remote.account.type, remote.permissions);

          if (!revokeAll) {
            const token = await this.github.createInstallationToken(
              jwt,
              current.githubInstallationId,
            );

            const repositories = await this.github.listInstallationRepositories(
              token.token,
            );

            const remoteIds = repositories.map((row) => row.id);

            if (new Set(remoteIds).size !== remoteIds.length) {
              throw new GitHubApiError('INVALID_RESPONSE');
            }

            // Archived repositories are not usable access even though GitHub
            // can continue returning them in the installation inventory.
            availableIds = repositories
              .filter((row) => !row.isArchived)
              .map((row) => row.id);
          }
        }
      } catch (error) {
        // Allow the scheduler to enforce provider backoff.
        if (error instanceof GitHubApiError && error.code === 'RATE_LIMITED') {
          throw error;
        }

        // A failed verification must not refresh lastVerifiedAt.
        // Never interpret temporary errors as a successful verification.
        return 'unavailable';
      }

      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
        SELECT id FROM "GitHubInstallation"
        WHERE id = ${installationId}
          AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;

          const latest = await tx.gitHubInstallation.findFirst({
            where: { ...scope, reconciliationToken },
          });

          // Reject results obtained before a newer installation update.
          if (!latest || latest.updatedAt.getTime() !== snapshotVersion) {
            return 'stale';
          }

          if (revokeAll) {
            const changed = await revokeGitHubInstallation(
              tx,
              organizationId,
              installationId,
            );

            if (!changed) {
              throw new Error('GitHub reconciliation conflict');
            }

            return 'revoked';
          }

          const missingScope = {
            organizationId,
            installationId,
            status: 'ACTIVE' as const,
            ...(availableIds.length > 0
              ? {
                  githubRepositoryId: {
                    notIn: availableIds,
                  },
                }
              : {}),
          };

          // Reconciliation only removes existing access.
          // It must never add or reactivate repositories.
          await tx.gitHubProjectRepository.deleteMany({
            where: {
              organizationId,
              repository: missingScope,
            },
          });

          const removed = await tx.gitHubRepository.updateMany({
            where: missingScope,
            data: {
              status: 'REMOVED',
              removedAt: new Date(),
            },
          });

          if (removed.count > 0) {
            await tx.gitHubConnectionAttempt.updateMany({
              where: {
                organizationId,
                consumedAt: null,
              },
              data: {
                consumedAt: new Date(),
              },
            });
          }

          await tx.gitHubInstallation.updateMany({
            where: scope,
            data: {
              lastVerifiedAt: new Date(),
              reconciliationToken: null,
              reconciliationLockedAt: null,
            },
          });

          return 'verified';
        },
        {
          maxWait: 5_000,
          timeout: 10_000,
        },
      );
    } finally {
      // Token fencing makes this safe after lease expiry, revocation, or a
      // successful transaction that already cleared the claim.
      await this.prisma.gitHubInstallation.updateMany({
        where: {
          ...scope,
          reconciliationToken,
        },
        data: {
          reconciliationToken: null,
          reconciliationLockedAt: null,
        },
      });
    }
  }
}
