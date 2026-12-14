import { UseGuards } from '@nestjs/common';
import { Args, Field, ID, Int, Mutation, ObjectType, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import { ForgeConversationService } from './forge-conversation.service.js';

@ObjectType()
export class ForgeProjectCitationView {
  @Field(() => String) kind!: string;
  @Field(() => ID) sourceId!: string;
  @Field(() => ID, { nullable: true }) taskId!: string | null;
  @Field(() => ID, { nullable: true }) parentId!: string | null;
  @Field(() => String) label!: string;
}

@ObjectType()
export class ForgeConversationAnswerView {
  @Field(() => String) answer!: string;
  @Field(() => [ID]) citedCommentIds!: string[];
  @Field(() => [ForgeProjectCitationView]) citations!: ForgeProjectCitationView[];
  @Field(() => Boolean) insufficientContext!: boolean;
  @Field(() => Int) reviewedMessages!: number;
  @Field(() => Boolean) hasEarlierMessages!: boolean;
  @Field(() => Boolean) truncatedMessages!: boolean;
}

@Resolver()
@UseGuards(JwtAuthGuard)
export class ForgeConversationResolver {
  constructor(private readonly service: ForgeConversationService) {}

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Mutation(() => ForgeConversationAnswerView)
  analyzeForgeConversation(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
    @Args('mode', { type: () => String }) mode: string,
    @Args('privacyAcknowledged', { type: () => Boolean }) privacyAcknowledged: boolean,
    @Args('question', { type: () => String, nullable: true }) question?: string,
  ) {
    return this.service.execute({
      userId: user.id,
      organizationId,
      projectId,
      taskId,
      mode,
      question,
      privacyAcknowledged,
    });
  }

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Mutation(() => ForgeConversationAnswerView)
  analyzeForgeProject(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
    @Args('mode', { type: () => String }) mode: string,
    @Args('privacyAcknowledged', { type: () => Boolean }) privacyAcknowledged: boolean,
    @Args('question', { type: () => String, nullable: true }) question?: string,
  ) {
    return this.service.execute({ userId: user.id, organizationId, projectId,
      mode, question, privacyAcknowledged });
  }

}
