import { UseGuards } from '@nestjs/common';
import { Args, ID, Query, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
} from '../auth/decorators/current-user.decorator.js';
import {
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard.js';
import {
  UUID_ARGUMENT_PIPE,
} from '../common/validation/input-validation.js';
import {
  GitHubProjectAnalyticsPage,
} from './entities/github-analytics.entity.js';
import {
  GitHubAnalyticsApiService,
} from './github-analytics-api.service.js';

@Resolver()
@UseGuards(JwtAuthGuard)
export class GitHubAnalyticsResolver {
  constructor(
    private readonly service: GitHubAnalyticsApiService,
  ) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Query(() => GitHubProjectAnalyticsPage)
  githubProjectAnalytics(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('after', { type: () => ID, nullable: true })
    after?: string | null,
  ) {
    return this.service.summarizeProject(
      user.id,
      organizationId,
      projectId,
      after ?? null,
    );
  }
}
