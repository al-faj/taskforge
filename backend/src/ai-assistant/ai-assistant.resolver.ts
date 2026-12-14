import { UseGuards } from '@nestjs/common';

import {
  Args,
  Field,
  ID,
  Int,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from '@nestjs/graphql';

import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

import {
  UUID_ARGUMENT_PIPE,
} from '../common/validation/input-validation.js';

import { AiAssistantService } from './ai-assistant.service.js';

@ObjectType()
export class AiAssistantProjectStatus {
  @Field(() => Boolean) enabled!: boolean;
  @Field(() => Boolean) canManageConsent!: boolean;
  @Field(() => Boolean) canIndex!: boolean;
}

@ObjectType()
export class AiAssistantIndexJob {
  @Field(() => ID) jobId!: string;
  @Field(() => ID) taskId!: string;
  @Field(() => String) state!: string;
}

@ObjectType()
export class AiAssistantMetrics {
  @Field(() => Int) total!: number;
  @Field(() => Int) todo!: number;
  @Field(() => Int) inProgress!: number;
  @Field(() => Int) inReview!: number;
  @Field(() => Int) completed!: number;
  @Field(() => Int) overdue!: number;
  @Field(() => Int) blocked!: number;
  @Field(() => Int) completionPercentage!: number;
}

@ObjectType()
export class AiAssistantAnswerView {
  @Field(() => String) answer!: string;
  @Field(() => [ID]) citedTaskIds!: string[];
  @Field(() => Boolean) insufficientContext!: boolean;
  @Field(() => AiAssistantMetrics) metrics!: AiAssistantMetrics;
  @Field(() => Int) retrievedChunks!: number;
  @Field(() => Int) staleCandidates!: number;
}

@ObjectType()
export class AiAssistantTaskOption {
  @Field(() => ID) id!: string;
  @Field(() => String) title!: string;
}

@ObjectType()
export class AiAssistantTaskPage {
  @Field(() => [AiAssistantTaskOption])
  items!: AiAssistantTaskOption[];

  @Field(() => Boolean)
  hasMore!: boolean;

  @Field(() => ID, { nullable: true })
  nextCursor!: string | null;
}

@ObjectType()
export class AiAssistantIndexBatch {
  @Field(() => [AiAssistantIndexJob])
  jobs!: AiAssistantIndexJob[];

  @Field(() => Boolean)
  paused!: boolean;

  @Field(() => Boolean)
  hasMore!: boolean;

  @Field(() => ID, { nullable: true })
  nextCursor!: string | null;
}

@Resolver()
@UseGuards(JwtAuthGuard)
export class AiAssistantResolver {
  constructor(
    private readonly service: AiAssistantService,
  ) {}

  @Query(() => AiAssistantProjectStatus)
  aiAssistantStatus(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
  ) {
    return this.service.status(
      user.id, organizationId, projectId,
    );
  }

  @Query(() => AiAssistantTaskPage)
  aiAssistantTasks(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('after', { type: () => ID, nullable: true })
    after?: string,
  ) {
    return this.service.listTasks(
      user.id, organizationId, projectId, after,
    );
  }

  @Mutation(() => Boolean)
  async setAiAssistantConsent(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('enabled', { type: () => Boolean })
    enabled: boolean,
    @Args('privacyAcknowledged', { type: () => Boolean })
    privacyAcknowledged: boolean,
  ) {
    await this.service.setConsent(
      user.id, organizationId, projectId,
      enabled, privacyAcknowledged,
    );

    return true;
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Mutation(() => AiAssistantIndexJob)
  requestAiAssistantIndex(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    taskId: string,
    @Args('privacyAcknowledged', { type: () => Boolean })
    privacyAcknowledged: boolean,
  ) {
    return this.service.enqueue(
      user.id, organizationId, projectId,
      taskId, privacyAcknowledged,
    );
  }

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Mutation(() => AiAssistantIndexBatch)
  requestAiAssistantProjectIndex(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('privacyAcknowledged', { type: () => Boolean })
    privacyAcknowledged: boolean,
    @Args('after', { type: () => ID, nullable: true })
    after?: string,
  ) {
    return this.service.enqueueProjectPage(
      user.id, organizationId, projectId,
      privacyAcknowledged, after,
    );
  }

  @Query(() => AiAssistantIndexJob)
  aiAssistantIndexStatus(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('jobId', { type: () => ID })
    jobId: string,
  ) {
    return this.service.indexStatus(
      user.id, organizationId, projectId, jobId,
    );
  }

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Mutation(() => AiAssistantAnswerView)
  askAiAssistant(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('question', { type: () => String })
    question: string,
    @Args('privacyAcknowledged', { type: () => Boolean })
    privacyAcknowledged: boolean,
  ) {
    return this.service.ask(
      user.id, organizationId, projectId,
      question, privacyAcknowledged,
    );
  }
}
