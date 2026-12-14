import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';
import {
  CreateProjectAnnouncementInput,
  DeleteProjectAnnouncementInput,
  ProjectAnnouncementsInput,
  SetProjectAnnouncementPinInput,
  UpdateProjectAnnouncementInput,
} from './project-announcement.input.js';
import {
  ProjectAnnouncement,
  ProjectAnnouncementPage,
} from './project-announcement.graphql.js';
import { ProjectAnnouncementService } from './project-announcement.service.js';

@Resolver(() => ProjectAnnouncement)
@UseGuards(JwtAuthGuard)
export class ProjectAnnouncementResolver {
  constructor(private readonly service: ProjectAnnouncementService) {}

  @Query(() => ProjectAnnouncementPage)
  projectAnnouncements(
    @CurrentUser() user: { id: string },
    @Args('input') input: ProjectAnnouncementsInput,
  ) {
    return this.service.list(user.id, input);
  }

  @Query(() => ProjectAnnouncement)
  projectAnnouncement(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('projectId', { type: () => ID }, UUID_ARGUMENT_PIPE) projectId: string,
    @Args('announcementId', { type: () => ID }, UUID_ARGUMENT_PIPE) announcementId: string,
  ) {
    return this.service.findOne(user.id, organizationId, projectId, announcementId);
  }

  @Mutation(() => ProjectAnnouncement)
  createProjectAnnouncement(
    @CurrentUser() user: { id: string },
    @Args('input') input: CreateProjectAnnouncementInput,
  ) {
    return this.service.create(user.id, input);
  }

  @Mutation(() => ProjectAnnouncement)
  updateProjectAnnouncement(
    @CurrentUser() user: { id: string },
    @Args('input') input: UpdateProjectAnnouncementInput,
  ) {
    return this.service.update(user.id, input);
  }

  @Mutation(() => ProjectAnnouncement)
  setProjectAnnouncementPin(
    @CurrentUser() user: { id: string },
    @Args('input') input: SetProjectAnnouncementPinInput,
  ) {
    return this.service.setPinned(user.id, input);
  }

  @Mutation(() => Boolean)
  deleteProjectAnnouncement(
    @CurrentUser() user: { id: string },
    @Args('input') input: DeleteProjectAnnouncementInput,
  ) {
    return this.service.remove(user.id, input);
  }
}
