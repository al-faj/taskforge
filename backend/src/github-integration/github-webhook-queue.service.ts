import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';

export const GITHUB_WEBHOOK_QUEUE = 'taskforge-github-webhooks';

export interface GitHubWebhookQueuePayload {
  deliveryId: string;
  organizationId: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isGitHubWebhookQueuePayload(
  value: unknown,
): value is GitHubWebhookQueuePayload {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return false;
  }

  const data = value as Record<string, unknown>;

  return (
    Object.keys(data).length === 2 &&
    Object.hasOwn(data, 'deliveryId') &&
    Object.hasOwn(data, 'organizationId') &&
    typeof data.deliveryId === 'string' &&
    UUID_PATTERN.test(data.deliveryId) &&
    typeof data.organizationId === 'string' &&
    UUID_PATTERN.test(data.organizationId)
  );
}

@Injectable()
export class GitHubWebhookQueueService {
  private readonly logger =
    new Logger(GitHubWebhookQueueService.name);

  constructor(
    @InjectQueue(GITHUB_WEBHOOK_QUEUE)
    private readonly queue: Queue<GitHubWebhookQueuePayload>,
  ) {
    this.queue.on?.('error', () => {
      this.logger.warn({
        event: 'redis.github_webhook_queue.connection_error',
        message: 'GitHub webhook queue connection error',
      });
    });
  }

  async recover(input: GitHubWebhookQueuePayload): Promise<boolean> {
    if (!isGitHubWebhookQueuePayload(input)) {
      throw new Error('Invalid GitHub webhook queue payload');
    }

    const job = await this.queue.getJob(
      `github-webhook-${input.deliveryId}`,
    );

    if (!job) {
      await this.enqueue(input);
      return true;
    }

    const state = await job.getState();

    if (state === 'failed' || state === 'completed') {
      await job.retry(state);
      return true;
    }

    // Leave waiting, delayed and active jobs untouched.
    return false;
  }

  async enqueue(
    input: GitHubWebhookQueuePayload,
  ): Promise<Job<GitHubWebhookQueuePayload>> {
    if (!isGitHubWebhookQueuePayload(input)) {
      throw new Error('Invalid GitHub webhook queue payload');
    }

    return this.queue.add(
      'process-delivery',
      {
        deliveryId: input.deliveryId,
        organizationId: input.organizationId,
      },
      {
        jobId: `github-webhook-${input.deliveryId}`,
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 2_000,
        },
        removeOnComplete: {
          age: 86400,
          count: 10000,
        },
        removeOnFail: {
          age: 604800,
          count: 10000,
        },
      },
    );
  }
}
