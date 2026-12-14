import { GitHubContributionHandler } from './github-contribution.handler.js';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import {
  GitHubWebhookQueueModule,
} from './github-webhook-queue.module.js';
import {
  GitHubWebhookHandler,
  GitHubWebhookProcessingService,
} from './github-webhook-processing.service.js';
import {
  GitHubLifecycleHandler,
} from './github-lifecycle.handler.js';
import {
  GitHubWebhookProcessor,
} from './github-webhook.processor.js';

@Module({
  imports: [
    PrismaModule,
    GitHubWebhookQueueModule,
  ],
  providers: [
    GitHubWebhookProcessingService,
    GitHubLifecycleHandler,
    GitHubContributionHandler,
    {
      provide: GitHubWebhookHandler,
      useExisting: GitHubContributionHandler,
    },
    GitHubWebhookProcessor,
  ],
  exports: [GitHubWebhookQueueModule],
})
export class GitHubWebhookWorkerModule {}
