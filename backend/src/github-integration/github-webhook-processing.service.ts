import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GitHubWebhookStatus,
  type GitHubWebhookDelivery,
  type Prisma,
} from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { parseInstallationId } from './github-webhook-ingress.service.js';
import {
  openGitHubWebhook,
  parseGitHubWebhookKeyring,
} from './github-webhook-keyring.js';
import { isGitHubWebhookQueuePayload } from './github-webhook-queue.service.js';

export const GITHUB_MAX_PROCESSING_ATTEMPTS = 5;
export const GITHUB_PROCESSING_LEASE_MS = 60_000;
export const GITHUB_MAX_DELIVERY_AGE_MS = 86_400_000;

type FailureCode =
  | 'PROCESSING_FAILED'
  | 'INVALID_PAYLOAD'
  | 'INSTALLATION_INACTIVE'
  | 'DELIVERY_EXPIRED';

class ProcessingFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}

/**
 * Handlers must perform database-only effects through the supplied
 * transaction. No external HTTP requests or independent commits.
 */
export abstract class GitHubWebhookHandler {
  abstract apply(
    tx: Prisma.TransactionClient,
    delivery: GitHubWebhookDelivery,
    raw: Buffer,
  ): Promise<void>;
}

@Injectable()
export class GitHubWebhookProcessingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async run(input: unknown, handler: GitHubWebhookHandler): Promise<void> {
    if (
      this.config.get<string>('GITHUB_INTEGRATION_ENABLED') !== 'true' ||
      this.config.get<string>('GITHUB_WEBHOOK_ENABLED') !== 'true'
    ) {
      throw new Error('GitHub webhook processing disabled');
    }

    if (!isGitHubWebhookQueuePayload(input)) {
      throw new Error('Invalid GitHub webhook queue payload');
    }

    const { deliveryId, organizationId } = input;
    const processingToken = randomUUID();
    const now = new Date();

    const scope = {
      id: deliveryId,
      organizationId,
    };

    const claimed = await this.prisma.gitHubWebhookDelivery.updateMany({
      where: {
        ...scope,
        attempts: { lt: GITHUB_MAX_PROCESSING_ATTEMPTS },
        OR: [
          {
            status: GitHubWebhookStatus.PENDING,
            nextAttemptAt: { lte: now },
          },
          {
            status: GitHubWebhookStatus.PROCESSING,
            lockedAt: {
              lt: new Date(now.getTime() - GITHUB_PROCESSING_LEASE_MS),
            },
          },
        ],
      },
      data: {
        status: GitHubWebhookStatus.PROCESSING,
        processingToken,
        lockedAt: now,
        attempts: { increment: 1 },
        lastErrorCode: null,
      },
    });

    if (claimed.count !== 1) {
      const existing = await this.prisma.gitHubWebhookDelivery.findFirst({
        where: scope,
        select: { status: true },
      });

      if (
        !existing ||
        existing.status === GitHubWebhookStatus.PROCESSED ||
        existing.status === GitHubWebhookStatus.DEAD_LETTER
      ) {
        return;
      }

      throw new Error('GitHub webhook delivery not ready');
    }

    const fencedScope = {
      ...scope,
      processingToken,
      status: GitHubWebhookStatus.PROCESSING,
    };

    try {
      const claimedDelivery =
        await this.prisma.gitHubWebhookDelivery.findFirstOrThrow({
          where: fencedScope,
          select: {
            installationId: true,
          },
        });

      await this.prisma.$transaction(
        async (tx) => {
          // Consistent lock order: installation before delivery.
          await tx.$queryRaw`
          SELECT id FROM "GitHubInstallation"
          WHERE id = ${claimedDelivery.installationId}
            AND "organizationId" = ${organizationId}
          FOR UPDATE
        `;

          await tx.$queryRaw`
          SELECT id FROM "GitHubWebhookDelivery"
          WHERE id = ${deliveryId}
            AND "organizationId" = ${organizationId}
          FOR UPDATE
        `;

          const delivery = await tx.gitHubWebhookDelivery.findFirstOrThrow({
            where: fencedScope,
          });

          if (
            !delivery.lockedAt ||
            delivery.lockedAt.getTime() <
              Date.now() - GITHUB_PROCESSING_LEASE_MS
          ) {
            throw new Error('Expired processing lease');
          }

          if (
            delivery.receivedAt.getTime() <=
            Date.now() - GITHUB_MAX_DELIVERY_AGE_MS
          ) {
            throw new ProcessingFailure('DELIVERY_EXPIRED');
          }

          const installation = await tx.gitHubInstallation.findFirst({
            where: {
              id: delivery.installationId,
              organizationId,
              status: 'ACTIVE',
            },
            select: {
              githubInstallationId: true,
              connectionGeneration: true,
            },
          });

          if (
            !installation ||
            delivery.connectionGeneration !== installation.connectionGeneration
          ) {
            throw new ProcessingFailure('INSTALLATION_INACTIVE');
          }

          if (!delivery.encryptedPayload || !delivery.encryptionKeyId) {
            throw new ProcessingFailure('INVALID_PAYLOAD');
          }

          const ring = parseGitHubWebhookKeyring(
            this.config.get('GITHUB_WEBHOOK_ACTIVE_KEY_ID'),
            this.config.get('GITHUB_WEBHOOK_ENCRYPTION_KEYS'),
          );

          let raw: Buffer | undefined;

          try {
            raw = openGitHubWebhook(
              Buffer.from(delivery.encryptedPayload),
              delivery.encryptionKeyId,
              ring,
              {
                organizationId,
                deliveryId: delivery.githubDeliveryId,
                eventName: delivery.eventName,
              },
            );

            const digest = createHash('sha256').update(raw).digest('hex');

            if (digest !== delivery.payloadDigest) {
              throw new ProcessingFailure('INVALID_PAYLOAD');
            }

            let githubInstallationId: string;

            try {
              githubInstallationId = parseInstallationId(
                raw,
                delivery.eventName,
              );
            } catch {
              throw new ProcessingFailure('INVALID_PAYLOAD');
            }

            if (githubInstallationId !== installation.githubInstallationId) {
              throw new ProcessingFailure('INVALID_PAYLOAD');
            }

            // Domain effects and completion must commit together.
            await handler.apply(tx, delivery, raw);

            const completed = await tx.gitHubWebhookDelivery.updateMany({
              where: fencedScope,
              data: {
                status: GitHubWebhookStatus.PROCESSED,
                lockedAt: null,
                processingToken: null,
                lastErrorCode: null,
                terminalAt: new Date(),
              },
            });

            if (completed.count !== 1) {
              throw new Error('Processing lease lost');
            }
          } finally {
            raw?.fill(0);

            for (const key of ring.keys.values()) {
              key.fill(0);
            }
          }
        },
        {
          maxWait: 5_000,
          timeout: 10_000,
        },
      );
    } catch (error) {
      const code: FailureCode =
        error instanceof ProcessingFailure ? error.code : 'PROCESSING_FAILED';

      const current = await this.prisma.gitHubWebhookDelivery.findFirst({
        where: fencedScope,
        select: { attempts: true },
      });

      // A stale worker cannot overwrite another worker's result.
      if (!current) return;

      const terminal =
        code !== 'PROCESSING_FAILED' ||
        current.attempts >= GITHUB_MAX_PROCESSING_ATTEMPTS;

      const updated = await this.prisma.gitHubWebhookDelivery.updateMany({
        where: fencedScope,
        data: {
          status: terminal
            ? GitHubWebhookStatus.DEAD_LETTER
            : GitHubWebhookStatus.PENDING,
          lockedAt: null,
          processingToken: null,
          lastErrorCode: code,
          terminalAt: terminal ? new Date() : null,
          nextAttemptAt: new Date(
            Date.now() + 1_000 * 2 ** Math.max(0, current.attempts - 1),
          ),
        },
      });

      if (updated.count !== 1) return;

      if (!terminal) {
        // Do not expose payloads, provider responses or raw errors.
        throw new Error('GitHub webhook processing failed');
      }
    }
  }
}
