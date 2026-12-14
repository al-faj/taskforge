import { UseGuards } from '@nestjs/common';
import { Args, ID, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import { ProjectTimeline } from './entities/project-timeline.entity.js';
import { ProjectTimelineService } from './project-timeline.service.js';

@Resolver()
@UseGuards(JwtAuthGuard)
export class ProjectTimelineResolver {
  constructor(private readonly service: ProjectTimelineService) {}

  @Query(() => ProjectTimeline)
  projectTimeline(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE)
    projectId: string,
  ) {
    return this.service.get(user.id, organizationId, projectId);
  }
}
