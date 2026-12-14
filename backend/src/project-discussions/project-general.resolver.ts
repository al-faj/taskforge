import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import {
  ProjectGeneralMessage, ProjectGeneralMessagePage, ProjectGeneralMessagesInput,
  CreateProjectGeneralMessageInput, ProjectGeneralMentionCandidate,
} from './project-general.graphql.js';
import { ProjectGeneralService } from './project-general.service.js';

@Resolver(() => ProjectGeneralMessage)
@UseGuards(JwtAuthGuard)
export class ProjectGeneralResolver {
  constructor(private readonly service: ProjectGeneralService) {}

  @Query(() => ProjectGeneralMessagePage)
  projectGeneralMessages(
    @CurrentUser() user: { id: string },
    @Args('input') input: ProjectGeneralMessagesInput,
  ) {
    return this.service.list(user.id, input);
  }

  @Query(() => [ProjectGeneralMentionCandidate])
  projectGeneralMentionCandidates(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
  ) {
    return this.service.mentionCandidates(user.id, organizationId, projectId);
  }

  @Mutation(() => ProjectGeneralMessage)
  createProjectGeneralMessage(
    @CurrentUser() user: { id: string },
    @Args('input') input: CreateProjectGeneralMessageInput,
  ) {
    return this.service.create(user.id, input);
  }

  @Query(() => [ProjectGeneralMessage])
  projectGeneralPinnedMessages(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
  ) {
    return this.service.pinned(user.id, organizationId, projectId);
  }

  @Mutation(() => ProjectGeneralMessage)
  setProjectGeneralMessagePin(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
    @Args('messageId', { type: () => ID }, UUID_ARGUMENT_PIPE) messageId: string,
    @Args('pinned', { type: () => Boolean }) pinned: boolean,
  ) {
    return this.service.setPinned(user.id, organizationId, projectId, messageId, pinned);
  }

  @Mutation(() => Boolean)
  deleteProjectGeneralMessage(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
    @Args('messageId', { type: () => ID }, UUID_ARGUMENT_PIPE) messageId: string,
  ) {
    return this.service.remove(user.id, organizationId, projectId, messageId);
  }
}
