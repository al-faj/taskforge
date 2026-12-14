import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GITHUB_MAX_DELIVERY_AGE_MS,
  GITHUB_MAX_PROCESSING_ATTEMPTS,
  GITHUB_PROCESSING_LEASE_MS,
} from './github-webhook-processing.service.js';
import {
  GitHubWebhookQueueService,
} from './github-webhook-queue.service.js';

const BATCH_SIZE = 100;
const DAY_MS = 86_400_000;
const RECOVERY_GRACE_MS = 60_000;
const PROCESSED_RETENTION_MS = 7 * DAY_MS;
const FAILED_RETENTION_MS = 30 * DAY_MS;

@Injectable()
export class GitHubWebhookRecoveryService {
  private readonly logger =
    new Logger(GitHubWebhookRecoveryService.name);

  private running = false;
  private cursor: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly queue?: GitHubWebhookQueueService,
  ) {}

  async runOnce(now = new Date()) {
    const result = {
      recovered: 0,
      exhausted: 0,
      purged: 0,
      failures: 0,
    };

    if (this.running) return result;

    this.running = true;

    try {
      const staleBefore = new Date(
        now.getTime() - GITHUB_PROCESSING_LEASE_MS,
      );

      const expiredBefore = new Date(
        now.getTime() - GITHUB_MAX_DELIVERY_AGE_MS,
      );

      const exhausted: Prisma.GitHubWebhookDeliveryWhereInput = {
        AND: [
          {
            OR: [
              { status: 'PENDING' },
              {
                status: 'PROCESSING',
                lockedAt: { lt: staleBefore },
              },
            ],
          },
          {
            OR: [
              {
                attempts: {
                  gte: GITHUB_MAX_PROCESSING_ATTEMPTS,
                },
              },
              {
                receivedAt: { lte: expiredBefore },
              },
            ],
          },
        ],
      };

      const exhaustedRows =
        await this.prisma.gitHubWebhookDelivery.findMany({
          where: exhausted,
          select: { id: true },
          orderBy: { id: 'asc' },
          take: BATCH_SIZE,
        });

      if (exhaustedRows.length > 0) {
        const updated =
          await this.prisma.gitHubWebhookDelivery.updateMany({
            where: {
              AND: [
                exhausted,
                {
                  id: {
                    in: exhaustedRows.map((row) => row.id),
                  },
                },
              ],
            },
            data: {
              status: 'DEAD_LETTER',
              processingToken: null,
              lockedAt: null,
              terminalAt: now,
              lastErrorCode: 'RECOVERY_LIMIT_REACHED',
            },
          });

        result.exhausted = updated.count;
      }

      const purgeable: Prisma.GitHubWebhookDeliveryWhereInput = {
        encryptedPayload: { not: null },
        OR: [
          {
            status: 'PROCESSED',
            receivedAt: {
              lte: new Date(
                now.getTime() - PROCESSED_RETENTION_MS,
              ),
            },
          },
          {
            status: 'DEAD_LETTER',
            receivedAt: {
              lte: new Date(
                now.getTime() - FAILED_RETENTION_MS,
              ),
            },
          },
        ],
      };

      const purgeableRows =
        await this.prisma.gitHubWebhookDelivery.findMany({
          where: purgeable,
          select: { id: true },
          orderBy: { id: 'asc' },
          take: BATCH_SIZE,
        });

      if (purgeableRows.length > 0) {
        const updated =
          await this.prisma.gitHubWebhookDelivery.updateMany({
            where: {
              AND: [
                purgeable,
                {
                  id: {
                    in: purgeableRows.map((row) => row.id),
                  },
                },
              ],
            },
            data: {
              encryptedPayload: null,
              encryptionKeyId: null,
              payloadPurgedAt: now,
            },
          });

        result.purged = updated.count;
      }

      if (
        this.queue &&
        this.config.get<string>('GITHUB_INTEGRATION_ENABLED') === 'true' &&
        this.config.get<string>('GITHUB_WEBHOOK_ENABLED') === 'true'
      ) {
        const recoverable: Prisma.GitHubWebhookDeliveryWhereInput = {
          attempts: { lt: GITHUB_MAX_PROCESSING_ATTEMPTS },
          receivedAt: { gt: expiredBefore },
          OR: [
            {
              status: 'PENDING',
              nextAttemptAt: { lte: now },
              updatedAt: {
                lte: new Date(now.getTime() - RECOVERY_GRACE_MS),
              },
            },
            {
              status: 'PROCESSING',
              lockedAt: { lt: staleBefore },
            },
          ],
          ...(this.cursor
            ? { id: { gt: this.cursor } }
            : {}),
        };

        const recoverableRows =
          await this.prisma.gitHubWebhookDelivery.findMany({
            where: recoverable,
            select: {
              id: true,
              organizationId: true,
            },
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
          });

        this.cursor = recoverableRows.length === BATCH_SIZE
          ? recoverableRows.at(-1)?.id
          : undefined;

        for (const row of recoverableRows) {
          try {
            const recovered = await this.queue.recover({
              deliveryId: row.id,
              organizationId: row.organizationId,
            });

            if (recovered) result.recovered++;
          } catch {
            result.failures++;
          }
        }
      }

      if (result.failures > 0) {
        this.logger.warn({
          event: 'github.webhook.recovery_failed',
          failures: result.failures,
        });
      }

      return result;
    } finally {
      this.running = false;
    }
  }
}
