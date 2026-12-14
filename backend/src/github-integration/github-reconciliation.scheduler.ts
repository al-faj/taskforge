import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { GitHubApiError } from './github-api.client.js';
import { GitHubReconciliationService } from './github-reconciliation.service.js';

const POLL_MS = 60_000;
const VERIFICATION_INTERVAL_MS = 15 * 60_000;
const BATCH_SIZE = 5;
const SHUTDOWN_TIMEOUT_MS = 5_000;

@Injectable()
export class GitHubReconciliationScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(GitHubReconciliationScheduler.name);

  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<void>;
  private cursor?: string;
  private running = false;
  private stopped = false;
  private retryAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly reconciliation: GitHubReconciliationService,
  ) {}

  onModuleInit(): void {
    this.schedule(POLL_MS);
  }

  private schedule(delay: number): void {
    if (this.stopped || this.timer) return;

    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.inFlight = this.tick();
    }, delay);

    this.timer.unref();
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn({
        event: 'github.reconciliation.cycle_failed',
      });
    } finally {
      this.schedule(POLL_MS);
    }
  }

  async runOnce(): Promise<void> {
    const now = Date.now();

    if (
      this.running ||
      this.stopped ||
      now < this.retryAt ||
      this.config.get('GITHUB_INTEGRATION_ENABLED') !== 'true' ||
      this.config.get('GITHUB_WEBHOOK_ENABLED') !== 'true'
    ) {
      return;
    }

    this.running = true;

    try {
      const rows = await this.prisma.gitHubInstallation.findMany({
        where: {
          status: 'ACTIVE',
          lastVerifiedAt: {
            lte: new Date(now - VERIFICATION_INTERVAL_MS),
          },
          ...(this.cursor ? { id: { gt: this.cursor } } : {}),
        },
        select: {
          id: true,
          organizationId: true,
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });

      for (const row of rows) {
        if (this.stopped) return;

        try {
          const result = await this.reconciliation.reconcile(
            row.organizationId,
            row.id,
          );

          this.cursor = row.id;

          if (result === 'unavailable') {
            this.logger.warn({
              event: 'github.reconciliation.provider_unavailable',
            });
          }
        } catch (error) {
          if (
            error instanceof GitHubApiError &&
            error.code === 'RATE_LIMITED'
          ) {
            const seconds = error.retryAfterSeconds ?? 60;

            this.retryAt = Date.now() + Math.max(60, seconds) * 1000;

            this.logger.warn({
              event: 'github.reconciliation.rate_limited',
            });

            return;
          }

          throw error;
        }
      }

      if (rows.length < BATCH_SIZE) {
        this.cursor = undefined;
      }
    } finally {
      this.running = false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    if (!this.inFlight) return;

    let timeout: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        this.inFlight,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(
              new Error('GitHub reconciliation shutdown deadline exceeded'),
            );
          }, SHUTDOWN_TIMEOUT_MS);
        }),
      ]);
    } catch {
      this.logger.warn({
        event: 'github.reconciliation.shutdown_timed_out',
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
