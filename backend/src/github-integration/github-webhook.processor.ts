import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { GITHUB_WEBHOOK_QUEUE } from './github-webhook-queue.service.js';
import {
  GitHubWebhookHandler,
  GitHubWebhookProcessingService,
} from './github-webhook-processing.service.js';

@Processor(GITHUB_WEBHOOK_QUEUE, {
  concurrency: 2,
})
export class GitHubWebhookProcessor extends WorkerHost {
  constructor(
    private readonly processing: GitHubWebhookProcessingService,
    private readonly handler: GitHubWebhookHandler,
  ) {
    super();
  }

  async process(job: Job<unknown>): Promise<void> {
    if (job.name !== 'process-delivery') {
      throw new Error('Invalid GitHub webhook job');
    }

    try {
      await this.processing.run(job.data, this.handler);
    } catch {
      throw new Error('GitHub webhook job failed');
    }
  }
}
