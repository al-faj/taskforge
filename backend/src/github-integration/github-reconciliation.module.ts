import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import {
  GITHUB_FETCH,
  GitHubApiClient,
} from './github-api.client.js';
import { GitHubSecurityService } from './github-security.service.js';
import {
  GitHubReconciliationService,
} from './github-reconciliation.service.js';
import {
  GitHubReconciliationScheduler,
} from './github-reconciliation.scheduler.js';

@Module({
  imports: [PrismaModule],
  providers: [
    GitHubSecurityService,
    GitHubApiClient,
    GitHubReconciliationService,
    GitHubReconciliationScheduler,
    {
      provide: GITHUB_FETCH,
      useValue: globalThis.fetch.bind(globalThis),
    },
  ],
})
export class GitHubReconciliationModule {}
