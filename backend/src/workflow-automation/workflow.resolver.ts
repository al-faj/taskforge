import {
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';

import {
  Args,
  Field,
  GraphQLISODateTime,
  ID,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from '@nestjs/graphql';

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
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  listWorkflowRules,
  createWorkflowRule,
  setWorkflowRuleEnabled,
} from './workflow-rules.js';

import {
  listWorkflowExecutions,
} from './workflow-history.js';

@ObjectType()
export class WorkflowRuleView {
  @Field(() => ID)
  id!: string;

  @Field(() => String)
  trigger!: string;

  @Field(() => String)
  action!: string;

  @Field(() => Boolean)
  enabled!: boolean;

  @Field(() => GraphQLISODateTime)
  effectiveAt!: Date;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;

  @Field(() => GraphQLISODateTime)
  updatedAt!: Date;
}

@ObjectType()
export class WorkflowExecutionView {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  taskId!: string;

  @Field(() => ID)
  ruleId!: string;

  @Field(() => String)
  trigger!: string;

  @Field(() => String)
  outcome!: string;

  @Field(() => String, { nullable: true })
  reason!: string | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class WorkflowExecutionPage {
  @Field(() => [WorkflowExecutionView])
  items!: WorkflowExecutionView[];

  @Field(() => Boolean)
  hasMore!: boolean;

  @Field(() => String, { nullable: true })
  nextCursor!: string | null;
}

@Resolver()
@UseGuards(JwtAuthGuard)
export class WorkflowResolver {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private assertEnabled(): void {
    if (
      process.env.WORKFLOW_AUTOMATION_ENABLED !== 'true'
    ) {
      throw new ForbiddenException(
        'Workflow automation is disabled',
      );
    }
  }

  @Query(() => [WorkflowRuleView])
  workflowRules(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
  ) {
    this.assertEnabled();

    return listWorkflowRules(this.prisma, {
      userId: user.id,
      organizationId,
      projectId,
    });
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Mutation(() => WorkflowRuleView)
  createWorkflowRule(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('trigger', { type: () => String })
    trigger: string,
    @Args('action', { type: () => String })
    action: string,
  ) {
    this.assertEnabled();

    return createWorkflowRule(
      this.prisma,
      {
        userId: user.id,
        organizationId,
        projectId,
      },
      trigger,
      action,
    );
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Mutation(() => WorkflowRuleView)
  setWorkflowRuleEnabled(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('ruleId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    ruleId: string,
    @Args('enabled', { type: () => Boolean })
    enabled: boolean,
  ) {
    this.assertEnabled();

    return setWorkflowRuleEnabled(
      this.prisma,
      {
        userId: user.id,
        organizationId,
        projectId,
      },
      ruleId,
      enabled,
    );
  }

  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Query(() => WorkflowExecutionPage)
  workflowExecutions(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
    @Args('after', { type: () => String, nullable: true })
    after?: string,
  ) {
    this.assertEnabled();

    return listWorkflowExecutions(
      this.prisma,
      {
        userId: user.id,
        organizationId,
        projectId,
      },
      after,
    );
  }
}
