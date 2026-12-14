import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  GitHubWebhookRecoveryService,
} from './github-webhook-recovery.service.js';

const POLL_INTERVAL_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

@Injectable()
export class GitHubWebhookRecoveryScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger =
    new Logger(GitHubWebhookRecoveryScheduler.name);

  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly recovery: GitHubWebhookRecoveryService,
  ) {}

  onModuleInit(): void {
    this.schedule(0);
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
      await this.recovery.runOnce();
    } catch {
      this.logger.warn({
        event: 'github.webhook.recovery_cycle_failed',
        message: 'GitHub webhook recovery cycle failed',
      });
    } finally {
      this.schedule(POLL_INTERVAL_MS);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.stopped) return;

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
            reject(new Error(
              'GitHub webhook recovery shutdown deadline exceeded',
            ));
          }, SHUTDOWN_TIMEOUT_MS);
        }),
      ]);
    } catch {
      this.logger.warn({
        event: 'github.webhook.recovery_shutdown_timed_out',
        message: 'Recovery shutdown deadline exceeded; unfinished deliveries remain recoverable',
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
