import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import {
  CompleteGitHubConnectionInput,
  GitHubProjectRepositoryInput,
  PrepareGitHubAuthorizationInput,
} from './dto/github-integration.input.js';
import {
  GitHubAuthorizationStart,
  GitHubReconnectStart,
  GitHubConnectionStart,
  GitHubConnectionView,
  GitHubRepositoryView,
} from './entities/github-integration.entity.js';
import { GitHubIntegrationService } from './github-integration.service.js';

@Resolver(() => GitHubConnectionView)
@UseGuards(JwtAuthGuard)
export class GitHubIntegrationResolver {
  constructor(private readonly service: GitHubIntegrationService) {}

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => GitHubConnectionStart)
  beginGitHubConnection(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
  ) {
    return this.service.beginConnection(user.id, organizationId);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => GitHubAuthorizationStart)
  prepareGitHubAuthorization(
    @CurrentUser() user: { id: string },
    @Args('input') input: PrepareGitHubAuthorizationInput,
  ) {
    return this.service.prepareAuthorization(user.id, input);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => GitHubConnectionView)
  completeGitHubConnection(
    @CurrentUser() user: { id: string },
    @Args('input') input: CompleteGitHubConnectionInput,
  ) {
    return this.service.completeConnection(user.id, input);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => GitHubReconnectStart)
  beginGitHubReconnect(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('connectionId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    connectionId: string,
  ) {
    return this.service.beginReconnect(
      user.id,
      organizationId,
      connectionId,
    );
  }

  @Query(() => [GitHubConnectionView])
  githubConnections(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
  ) {
    return this.service.listConnections(user.id, organizationId);
  }

  @Mutation(() => GitHubRepositoryView)
  linkGitHubRepository(
    @CurrentUser() user: { id: string },
    @Args('input') input: GitHubProjectRepositoryInput,
  ) {
    return this.service.linkRepository(user.id, input);
  }

  @Mutation(() => Boolean)
  unlinkGitHubRepository(
    @CurrentUser() user: { id: string },
    @Args('input') input: GitHubProjectRepositoryInput,
  ) {
    return this.service.unlinkRepository(user.id, input);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  disconnectGitHubConnection(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('connectionId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    connectionId: string,
  ) {
    return this.service.disconnect(user.id, organizationId, connectionId);
  }
}
