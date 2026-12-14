import { Injectable } from '@nestjs/common';
import type {
  GitHubWebhookDelivery,
  Prisma,
} from '@prisma/client';
import {
  parseGitHubId,
  quoteGitHubIdNumbers,
} from './github-api.client.js';
import {
  GitHubWebhookHandler,
} from './github-webhook-processing.service.js';
import {
  revokeGitHubInstallation,
} from './github-installation-revocation.js';

function record(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

@Injectable()
export class GitHubLifecycleHandler extends GitHubWebhookHandler {
  override async apply(
    tx: Prisma.TransactionClient,
    delivery: GitHubWebhookDelivery,
    raw: Buffer,
  ): Promise<void> {
    // Phase 4 must supply real commit and PR processing.
    // Never silently acknowledge unimplemented domain effects.
    if (
      delivery.eventName !== 'installation' &&
      delivery.eventName !== 'installation_repositories'
    ) {
      throw new Error('GitHub contribution handler unavailable');
    }

    const payload: unknown = JSON.parse(
      quoteGitHubIdNumbers(raw.toString('utf8')),
    );

    if (
      !record(payload) ||
      !record(payload.installation) ||
      !record(payload.installation.account) ||
      typeof payload.action !== 'string'
    ) {
      throw new Error('Invalid GitHub lifecycle payload');
    }

    const { organizationId, installationId } = delivery;

    const installation =
      await tx.gitHubInstallation.findFirstOrThrow({
        where: {
          id: installationId,
          organizationId,
          status: 'ACTIVE',
        },
        select: {
          githubInstallationId: true,
          githubAppId: true,
          githubAccountId: true,
          repositorySelection: true,
        },
      });

    if (
      parseGitHubId(payload.installation.id) !==
        installation.githubInstallationId ||
      parseGitHubId(payload.installation.app_id) !==
        installation.githubAppId ||
      parseGitHubId(payload.installation.account.id) !==
        installation.githubAccountId
    ) {
      throw new Error('Invalid GitHub lifecycle identity');
    }

    const revoke = async () => {
      const changed = await revokeGitHubInstallation(
        tx, organizationId, installationId,
      );

      if (!changed) {
        throw new Error('GitHub installation revocation failed');
      }
    };

    if (delivery.eventName === 'installation') {
      switch (payload.action) {
        case 'deleted':
        case 'suspend':
        case 'new_permissions_accepted':
          await revoke();
          return;

        case 'created':
        case 'unsuspend':
          // Positive lifecycle events cannot grant access.
          return;

        default:
          throw new Error('Unsupported GitHub installation action');
      }
    }

    if (
      payload.action !== 'added' &&
      payload.action !== 'removed'
    ) {
      throw new Error('Unsupported GitHub repository action');
    }

    const selection = payload.repository_selection;

    if (selection !== 'all' && selection !== 'selected') {
      throw new Error('Invalid GitHub repository selection');
    }

    const expectedSelection =
      installation.repositorySelection === 'ALL'
        ? 'all'
        : 'selected';

    // Selection changes may omit individual removed repository IDs.
    if (selection !== expectedSelection) {
      await revoke();
      return;
    }

    if (
      !Array.isArray(payload.repositories_added) ||
      !Array.isArray(payload.repositories_removed)
    ) {
      throw new Error('Invalid GitHub repository changes');
    }

    const removed = payload.repositories_removed as unknown[];

    // Fail closed for ambiguous removal events or excessive lists.
    if (
      removed.length > 1000 ||
      (payload.action === 'removed' && removed.length === 0)
    ) {
      await revoke();
      return;
    }

    const githubRepositoryIds = [...new Set(
      removed.map((repository) => {
        if (!record(repository)) {
          throw new Error('Invalid removed GitHub repository');
        }

        return parseGitHubId(repository.id);
      }),
    )];

    if (githubRepositoryIds.length === 0) {
      // Newly added repositories require verified reconnection.
      return;
    }

    const repositoryScope = {
      organizationId,
      installationId,
      githubRepositoryId: {
        in: githubRepositoryIds,
      },
      status: 'ACTIVE' as const,
    };

    // Reject OAuth proofs that may predate repository revocation.
    await tx.gitHubConnectionAttempt.updateMany({
      where: {
        organizationId,
        consumedAt: null,
      },
      data: {
        consumedAt: new Date(),
      },
    });

    await tx.gitHubProjectRepository.deleteMany({
      where: {
        organizationId,
        repository: repositoryScope,
      },
    });

    await tx.gitHubRepository.updateMany({
      where: repositoryScope,
      data: {
        status: 'REMOVED',
        removedAt: new Date(),
      },
    });
  }
}
