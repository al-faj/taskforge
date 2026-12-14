import { GitHubAnalyticsResolver } from './github-analytics.resolver.js';
import { GitHubAnalyticsApiService } from './github-analytics-api.service.js';
import { GitHubContributionAnalyticsService } from './github-contribution-analytics.service.js';
import { GitHubWebhookController } from './github-webhook.controller.js';
import { GitHubWebhookIngressService } from './github-webhook-ingress.service.js';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { GITHUB_FETCH, GitHubApiClient } from './github-api.client.js';
import { GitHubIntegrationResolver } from './github-integration.resolver.js';
import { GitHubIntegrationService } from './github-integration.service.js';
import { GitHubSecurityService } from './github-security.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [GitHubWebhookController],
  providers: [
    GitHubAnalyticsResolver,
    GitHubAnalyticsApiService,
    GitHubContributionAnalyticsService,
    GitHubWebhookIngressService,
    GitHubSecurityService,
    GitHubApiClient,
    GitHubIntegrationService,
    GitHubIntegrationResolver,
    { provide: GITHUB_FETCH, useValue: globalThis.fetch.bind(globalThis) },
  ],
  exports: [GitHubSecurityService, GitHubApiClient],
})
export class GitHubIntegrationModule {}
