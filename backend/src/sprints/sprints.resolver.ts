import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  SprintDetailsInput,
  SprintRefInput,
  SprintTaskInput,
  SprintUpdateInput,
  SprintWorkspaceInput,
} from './dto/sprint.input.js';
import {
  SprintSummary,
  SprintWorkspace,
} from './entities/sprint.entity.js';
import { SprintsService } from './sprints.service.js';

@Resolver()
@UseGuards(JwtAuthGuard)
export class SprintsResolver {
  constructor(private readonly service: SprintsService) {}

  @Query(() => SprintWorkspace)
  sprintWorkspace(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintWorkspaceInput,
  ) {
    return this.service.workspace(user.id, input);
  }

  @Mutation(() => SprintSummary)
  createSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintDetailsInput,
  ) {
    return this.service.create(user.id, input);
  }

  @Mutation(() => SprintSummary)
  updateSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintUpdateInput,
  ) {
    return this.service.update(user.id, input);
  }

  @Mutation(() => Boolean)
  addTaskToSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintTaskInput,
  ) {
    return this.service.addTask(user.id, input);
  }

  @Mutation(() => Boolean)
  removeTaskFromSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintTaskInput,
  ) {
    return this.service.removeTask(user.id, input);
  }

  @Mutation(() => SprintSummary)
  startSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintRefInput,
  ) {
    return this.service.start(user.id, input);
  }

  @Mutation(() => SprintSummary)
  completeSprint(
    @CurrentUser() user: { id: string },
    @Args('input') input: SprintRefInput,
  ) {
    return this.service.complete(user.id, input);
  }
}
