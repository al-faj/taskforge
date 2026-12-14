import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CommentMentionCandidate } from './entities/comment-mention-candidate.entity.js';
import { CommentReportRecord } from './entities/comment-report.entity.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CreateTaskCommentInput } from './dto/create-task-comment.input.js';
import { UpdateTaskCommentInput } from './dto/update-task-comment.input.js';
import { TaskCommentsPaginationInput } from './dto/task-comments-pagination.input.js';
import { TaskCommentsPage } from './entities/task-comments-page.entity.js';
import { TaskComment } from './entities/task-comment.entity.js';
import { TaskCommentsService } from './task-comments.service.js';
import { UUID_ARGUMENT_PIPE } from '../common/validation/input-validation.js';

@Resolver(() => TaskComment)
@UseGuards(JwtAuthGuard)
export class TaskCommentsResolver {
  constructor(private readonly service: TaskCommentsService) {}

  @Mutation(() => TaskComment)
  createTaskComment(
    @CurrentUser() user: { id: string },
    @Args('input') input: CreateTaskCommentInput,
  ) {
    return this.service.create(user.id, input);
  }

  @Mutation(() => TaskComment)
  updateTaskComment(
    @CurrentUser() user: { id: string },
    @Args('input') input: UpdateTaskCommentInput,
  ) {
    return this.service.update(user.id, input);
  }

  @Mutation(() => Boolean)
  deleteTaskComment(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
    @Args('commentId', { type: () => ID }, UUID_ARGUMENT_PIPE) commentId: string,
  ) {
    return this.service.delete(user.id, organizationId, taskId, commentId);
  }

  @Mutation(() => TaskComment)
  setTaskCommentPinned(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
    @Args('commentId', { type: () => ID }, UUID_ARGUMENT_PIPE) commentId: string,
    @Args('pinned', { type: () => Boolean }) pinned: boolean,
  ) {
    return this.service.setPinned(user.id, organizationId, taskId, commentId, pinned);
  }

  @Mutation(() => Boolean)
  reportTaskComment(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
    @Args('commentId', { type: () => ID }, UUID_ARGUMENT_PIPE) commentId: string,
    @Args('reason') reason: string,
  ) {
    return this.service.report(user.id, organizationId, taskId, commentId, reason);
  }

  @Query(() => [CommentReportRecord])
  taskCommentReports(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
  ) {
    return this.service.findReports(user.id, organizationId, taskId);
  }

  @Query(() => [TaskComment])
  pinnedTaskComments(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
  ) {
    return this.service.findPinned(user.id, organizationId, taskId);
  }

  @Query(() => [CommentMentionCandidate])
  taskCommentMentionCandidates(
    @CurrentUser() user: { id: string },
    @Args('organizationId', { type: () => ID }, UUID_ARGUMENT_PIPE) organizationId: string,
    @Args('taskId', { type: () => ID }, UUID_ARGUMENT_PIPE) taskId: string,
  ) {
    return this.service.mentionCandidates(user.id, organizationId, taskId);
  }

  @Query(() => TaskCommentsPage)
  taskComments(
    @CurrentUser() user: { id: string },
    @Args('input') input: TaskCommentsPaginationInput,
  ) {
    return this.service.findByTask(user.id, input);
  }
}
