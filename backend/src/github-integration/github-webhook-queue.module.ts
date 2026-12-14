import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QueuesModule } from '../queues/queues.module.js';
import {
  GITHUB_WEBHOOK_QUEUE,
  GitHubWebhookQueueService,
} from './github-webhook-queue.service.js';

@Module({
  imports: [
    QueuesModule,
    BullModule.registerQueue({
      name: GITHUB_WEBHOOK_QUEUE,
    }),
  ],
  providers: [GitHubWebhookQueueService],
  exports: [GitHubWebhookQueueService, BullModule],
})
export class GitHubWebhookQueueModule {}
