import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import { AiPlanningService } from './ai-planning.service.js';
import { AiPlanningJobsService } from './ai-planning-jobs.service.js';
import {
  AiPlanningUsageInput,
  ApproveAiPlanningDraftInput,
  CreateAiPlanningDraftInput,
  ListAiPlanningDraftsInput,
  ListAiPlanningJobsInput,
  RequestAiPlanningJobInput,
  UpdateAiPlanningDraftInput,
} from './dto/ai-planning.input.js';
import {
  AiDraftApproval,
  AiPlanningDraftView,
  AiPlanningJobView,
  AiPlanningUsageView,
} from './entities/ai-planning.entity.js';

@Resolver(() => AiPlanningDraftView)
@UseGuards(JwtAuthGuard)
export class AiPlanningResolver {
  constructor(
    private readonly service: AiPlanningService,
    private readonly jobs: AiPlanningJobsService,
  ) {}

  @Mutation(() => AiPlanningDraftView)
  createAiPlanningDraft(
    @CurrentUser() user: { id: string },
    @Args('input') input: CreateAiPlanningDraftInput,
  ) {
    return this.service.create(user.id, input);
  }

  @Query(() => AiPlanningDraftView)
  aiPlanningDraft(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('draftId', { type: () => ID }, UUID_ARGUMENT_PIPE) draftId: string,
  ) {
    return this.service.get(user.id, organizationId, draftId);
  }

  @Query(() => [AiPlanningDraftView])
  aiPlanningDrafts(
    @CurrentUser() user: { id: string },
    @Args('input') input: ListAiPlanningDraftsInput,
  ) {
    return this.service.list(user.id, input);
  }

  @Mutation(() => AiPlanningDraftView)
  updateAiPlanningDraft(
    @CurrentUser() user: { id: string },
    @Args('input') input: UpdateAiPlanningDraftInput,
  ) {
    return this.service.update(user.id, input);
  }

  @Mutation(() => AiDraftApproval)
  approveAiPlanningDraft(
    @CurrentUser() user: { id: string },
    @Args('input') input: ApproveAiPlanningDraftInput,
  ) {
    return this.service.approve(user.id, input);
  }

  @Mutation(() => AiPlanningJobView)
  requestAiPlanningJob(
    @CurrentUser() user: { id: string },
    @Args('input') input: RequestAiPlanningJobInput,
  ) {
    return this.jobs.request(user.id, input);
  }

  @Query(() => AiPlanningJobView)
  aiPlanningJob(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('jobId', { type: () => ID }, UUID_ARGUMENT_PIPE) jobId: string,
  ) {
    return this.jobs.get(user.id, organizationId, jobId);
  }

  @Query(() => [AiPlanningJobView])
  aiPlanningJobs(
    @CurrentUser() user: { id: string },
    @Args('input') input: ListAiPlanningJobsInput,
  ) {
    return this.jobs.list(user.id, input);
  }

  @Mutation(() => AiPlanningJobView)
  cancelAiPlanningJob(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('jobId', { type: () => ID }, UUID_ARGUMENT_PIPE) jobId: string,
  ) {
    return this.jobs.cancel(user.id, organizationId, jobId);
  }

  @Query(() => [AiPlanningUsageView])
  aiPlanningUsage(
    @CurrentUser() user: { id: string },
    @Args('input') input: AiPlanningUsageInput,
  ) {
    return this.jobs.usage(user.id, input);
  }
}
