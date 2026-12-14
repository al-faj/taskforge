import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DiscussionAttachmentKind, NotificationType, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { CreateTaskCommentInput } from './dto/create-task-comment.input.js';
import { UpdateTaskCommentInput } from './dto/update-task-comment.input.js';
import { TaskCommentsPaginationInput } from './dto/task-comments-pagination.input.js';
import {
  decodeTaskCommentCursor,
  encodeTaskCommentCursor,
} from './task-comments-cursor.js';
import { bindReadyDiscussionAttachments } from '../project-discussions/discussion-attachment-lifecycle.js';
import { selectedDiscussionAttachments } from '../project-discussions/discussion-attachment-selection.js';
import { containsUnsupportedControlCharacters } from '../common/validation/input-validation.js';

@Injectable()
export class TaskCommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  private async getMembership(userId: string, organizationId: string) {
    const membership = await this.prisma.organizationMember.findUnique({
      where: {
        userId_organizationId: { userId, organizationId },
      },
      select: {
        userId: true,
        organizationId: true,
        role: true,
      },
    });

    if (!membership) {
      throw new ForbiddenException(
        'You are not a member of this organization',
      );
    }

    return membership;
  }

  private async getTask(organizationId: string, taskId: string) {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, organizationId, deletedAt: null },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        title: true,
        assigneeId: true,
        project: {
          select: { status: true },
        },
      },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    return task;
  }

  private async assertProjectMembership(userId: string, projectId: string) {
    const projectMembership = await this.prisma.projectMember.findUnique({
      where: {
        projectId_userId: { projectId, userId },
      },
      select: { id: true },
    });

    if (!projectMembership) {
      throw new ForbiddenException(
        'You must be a project member to access task comments',
      );
    }
  }

  async create(userId: string, input: CreateTaskCommentInput) {
    const { organizationId, taskId } = input;
    const attachmentIds = selectedDiscussionAttachments(input.attachmentIds);
    const content = input.content.trim();

    if (!content && attachmentIds.length === 0) {
      throw new BadRequestException('Comment content cannot be empty');
    }
    if (content.length > 5000 || containsUnsupportedControlCharacters(content, true)) {
      throw new BadRequestException('Comment content must be 1 to 5000 valid characters');
    }

    const membership = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);

    if (input.parentId) {
      const parent = await this.prisma.taskComment.findFirst({
        where: { id: input.parentId, organizationId, taskId, deletedAt: null },
        select: { id: true, parentId: true },
      });
      if (!parent || parent.parentId) {
        throw new BadRequestException('Reply must target a live root comment');
      }
    }
    const mentionedUserIds = [...new Set(input.mentionedUserIds ?? [])];
    if (mentionedUserIds.length > 10) {
      throw new BadRequestException('Too many mentioned members');
    }
    if (mentionedUserIds.length) {
      const eligible = await this.prisma.projectMember.findMany({
        where: { projectId: task.projectId, organizationId, userId: { in: mentionedUserIds } },
        select: { userId: true },
      });
      if (eligible.length !== mentionedUserIds.length) {
        throw new BadRequestException('Mentions must be project members');
      }
    }

    if (task.project.status === 'ARCHIVED') {
      throw new BadRequestException(
        'Cannot add comments to an archived project',
      );
    }

    if (membership.role === Role.EMPLOYEE) {
      await this.assertProjectMembership(userId, task.projectId);
    }

    return this.prisma.$transaction(async (tx) => {
      if (attachmentIds.length && input.parentId) {
        const roots = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "TaskComment" WHERE "id" = ${input.parentId} AND "organizationId" = ${organizationId} AND "taskId" = ${taskId} AND "parentId" IS NULL AND "deletedAt" IS NULL FOR SHARE`;
        if (roots.length !== 1) throw new BadRequestException('Reply must target a live root comment');
      }
      const comment = await tx.taskComment.create({
        data: {
          organizationId,
          taskId,
          authorId: userId,
          content,
          ...(input.parentId ? { parentId: input.parentId } : {}),
          ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
        },
        include: {
          author: {
            select: {
              user: {
                select: {
                  id: true,
                  name: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      });

      if (attachmentIds.length) {
        await bindReadyDiscussionAttachments(tx, userId, {
          organizationId, projectId: task.projectId, taskId, kind: DiscussionAttachmentKind.TASK,
        }, comment.id, attachmentIds);
      }
      const notify = new Set(mentionedUserIds);
      if (task.assigneeId) notify.add(task.assigneeId);
      if (input.parentId) {
        const parent = await tx.taskComment.findUnique({
          where: { id: input.parentId }, select: { authorId: true },
        });
        if (parent) notify.add(parent.authorId);
      }
      notify.delete(userId);
      for (const recipientId of notify) {
        await this.notificationsService.createForRecipient(tx, {
          organizationId,
          recipientId,
          taskId,
          type: NotificationType.TASK_COMMENTED,
          message: mentionedUserIds.includes(recipientId)
            ? `You were mentioned in a task discussion: ${task.title}`
            : input.parentId
              ? `New reply on task: ${task.title}`
              : `New comment on task: ${task.title}`,
        });
      }

      return {
        ...comment,
        author: comment.author.user,
      };
    });
  }

  async findByTask(userId: string, input: TaskCommentsPaginationInput) {
    const { organizationId, taskId, first, after } = input;

    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new BadRequestException('Page size must be an integer between 1 and 100');
    }

    const membership = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);

    if (membership.role === Role.EMPLOYEE) {
      await this.assertProjectMembership(userId, task.projectId);
    }

    const cursor = after ? decodeTaskCommentCursor(after) : null;

    const comments = await this.prisma.taskComment.findMany({
      where: {
        organizationId,
        taskId,
        ...(cursor && {
          OR: [
            { createdAt: { lt: new Date(cursor.createdAt) } },
            {
              createdAt: new Date(cursor.createdAt),
              id: { lt: cursor.id },
            },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: first + 1,
      include: {
        author: {
          select: {
            user: {
              select: {
                id: true,
                name: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });

    const hasMore = comments.length > first;
    const pageComments = hasMore ? comments.slice(0, first) : comments;

    const items = pageComments.slice().reverse().map((comment) => ({
      ...comment,
      content: comment.deletedAt ? '[Comment removed]' : comment.content,
      mentionedUserIds: comment.deletedAt ? [] : (comment.mentionedUserIds ?? []),
      author: comment.author.user,
    }));

    // Parents of displayed replies may fall outside this cursor page. Fetch
    // only referenced roots within the already authorized organization/task.
    // A page has at most 100 items, so this is one bounded query (no N+1).
    const loadedIds = new Set(pageComments.map((comment) => comment.id));
    const missingParentIds = [...new Set(pageComments
      .map((comment) => comment.parentId)
      .filter((id): id is string => Boolean(id) && !loadedIds.has(id as string)))];
    const parentComments = missingParentIds.length
      ? await this.prisma.taskComment.findMany({
          where: { id: { in: missingParentIds }, organizationId, taskId, parentId: null },
          include: { author: { select: { user: { select: {
            id: true, name: true, createdAt: true,
          } } } } },
        })
      : [];
    const parents = parentComments.map((comment) => ({
      ...comment,
      content: comment.deletedAt ? '[Comment removed]' : comment.content,
      mentionedUserIds: comment.deletedAt ? [] : (comment.mentionedUserIds ?? []),
      author: comment.author.user,
    }));

    // This cursor points to the oldest item; subsequent pages go further back.
    const lastComment = pageComments.at(-1);

    return {
      items,
      parents,
      nextCursor:
        hasMore && lastComment
          ? encodeTaskCommentCursor({
              createdAt: lastComment.createdAt.toISOString(),
              id: lastComment.id,
            })
          : null,
      hasMore,
    };
  }

  private async getComment(
    organizationId: string,
    taskId: string,
    commentId: string,
  ) {
    const comment = await this.prisma.taskComment.findFirst({
      where: { id: commentId, organizationId, taskId, task: { deletedAt: null } },
      select: {
        id: true,
        organizationId: true,
        taskId: true,
        authorId: true,
        deletedAt: true,
        parentId: true,
        pinnedAt: true,
        task: {
          select: {
            projectId: true,
            project: { select: { status: true } },
          },
        },
      },
    });

    if (!comment) {
      throw new NotFoundException('Comment not found');
    }

    return comment;
  }

  private async authorizeCommentModification(
    userId: string,
    organizationId: string,
    taskId: string,
    commentId: string,
    action: 'update' | 'delete',
  ) {
    const membership = await this.getMembership(userId, organizationId);
    const comment = await this.getComment(
      organizationId,
      taskId,
      commentId,
    );

    if (comment.deletedAt) {
      throw new BadRequestException('Comment has been removed');
    }
    if (comment.task.project.status === 'ARCHIVED') {
      throw new BadRequestException(
        'Cannot modify comments in an archived project',
      );
    }

    // Editing is always restricted to the original author.
    // Admins and managers may delete other users' comments for moderation.
    if (action === 'update' && comment.authorId !== userId) {
      throw new ForbiddenException(
        'You can only modify your own comments',
      );
    }

    if (membership.role !== Role.ADMIN) {
      await this.assertProjectMembership(userId, comment.task.projectId);

      if (membership.role === Role.EMPLOYEE && comment.authorId !== userId) {
        throw new ForbiddenException(
          'You can only modify your own comments',
        );
      }
    }

    return comment;
  }

  async update(userId: string, input: UpdateTaskCommentInput) {
    const { organizationId, taskId, commentId } = input;
    const content = input.content.trim();

    if (!content) {
      throw new BadRequestException('Comment content cannot be empty');
    }
    if (content.length > 5000 || containsUnsupportedControlCharacters(content, true)) {
      throw new BadRequestException('Comment content must be 1 to 5000 valid characters');
    }

    await this.authorizeCommentModification(
      userId,
      organizationId,
      taskId,
      commentId,
      'update',
    );

    const comment = await this.prisma.taskComment.update({
      where: { id: commentId, organizationId, taskId },
      data: { content },
      include: {
        author: {
          select: {
            user: {
              select: { id: true, name: true, createdAt: true },
            },
          },
        },
      },
    });

    return { ...comment, author: comment.author.user };
  }

  async delete(
    userId: string,
    organizationId: string,
    taskId: string,
    commentId: string,
  ) {
    await this.authorizeCommentModification(
      userId,
      organizationId,
      taskId,
      commentId,
      'delete',
    );

    // Audit and soft-deletion are atomic; do not lose replies or moderation history.
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.taskComment.updateMany({
        where: { id: commentId, organizationId, taskId, deletedAt: null },
        data: { deletedAt: new Date(), deletedById: userId, pinnedAt: null, pinnedById: null },
      });
      if (result.count !== 1) {
        throw new NotFoundException('Comment not found');
      }
      await tx.taskCommentModerationEvent.create({
        data: { organizationId, taskId, commentId, actorId: userId, action: 'DELETE' },
      });
    });
    return true;
  }

  private async authorizeModerator(userId: string, organizationId: string, taskId: string) {
    const member = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);
    if (member.role === Role.EMPLOYEE) throw new ForbiddenException('Moderator permission required');
    if (member.role === Role.MANAGER) await this.assertProjectMembership(userId, task.projectId);
    if (task.project.status === 'ARCHIVED') throw new BadRequestException('Cannot modify comments in an archived project');
    return task;
  }

  async setPinned(userId: string, organizationId: string, taskId: string, commentId: string, pinned: boolean) {
    await this.authorizeModerator(userId, organizationId, taskId);
    const target = await this.getComment(organizationId, taskId, commentId);
    if (target.deletedAt) throw new BadRequestException('Cannot pin removed comments');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.taskComment.update({
        where: { id: commentId, organizationId, taskId, deletedAt: null },
        data: { pinnedAt: pinned ? new Date() : null, pinnedById: pinned ? userId : null },
        include: { author: { select: { user: { select: { id: true, name: true, createdAt: true } } } } },
      });
      await tx.taskCommentModerationEvent.create({
        data: { organizationId, taskId, commentId, actorId: userId, action: pinned ? 'PIN' : 'UNPIN' },
      });
      return { ...updated, author: updated.author.user };
    });
  }

  async report(userId: string, organizationId: string, taskId: string, commentId: string, reason: string) {
    const trimmed = reason.trim();
    if (trimmed.length < 5 || trimmed.length > 500 || containsUnsupportedControlCharacters(trimmed, true)) {
      throw new BadRequestException('Report reason must be 5 to 500 valid characters');
    }
    const member = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);
    if (member.role !== Role.ADMIN) await this.assertProjectMembership(userId, task.projectId);
    const target = await this.getComment(organizationId, taskId, commentId);
    if (target.deletedAt) throw new BadRequestException('Cannot report removed comments');
    const existing = await this.prisma.taskCommentReport.findUnique({
      where: { commentId_reporterId: { commentId, reporterId: userId } }, select: { id: true },
    });
    if (existing) return true;
    await this.prisma.taskCommentReport.create({
      data: { organizationId, taskId, commentId, reporterId: userId, reason: trimmed },
    });
    return true;
  }

  async findReports(userId: string, organizationId: string, taskId: string) {
    await this.authorizeModerator(userId, organizationId, taskId);
    const reports = await this.prisma.taskCommentReport.findMany({
      where: { organizationId, taskId, comment: { deletedAt: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
      include: { comment: { select: { content: true } } },
    });
    return reports.map((report) => ({
      id: report.id,
      commentId: report.commentId,
      reporterId: report.reporterId,
      reason: report.reason,
      contentPreview: report.comment.content.slice(0, 300),
      createdAt: report.createdAt,
    }));
  }

  async findPinned(userId: string, organizationId: string, taskId: string) {
    const member = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);
    if (member.role !== Role.ADMIN) await this.assertProjectMembership(userId, task.projectId);
    const items = await this.prisma.taskComment.findMany({
      where: { organizationId, taskId, pinnedAt: { not: null }, deletedAt: null },
      orderBy: [{ pinnedAt: 'desc' }, { id: 'desc' }],
      take: 3,
      include: { author: { select: { user: { select: { id: true, name: true, createdAt: true } } } } },
    });
    return items.map((item) => ({ ...item, author: item.author.user }));
  }

  async mentionCandidates(userId: string, organizationId: string, taskId: string) {
    const member = await this.getMembership(userId, organizationId);
    const task = await this.getTask(organizationId, taskId);
    if (member.role !== Role.ADMIN) await this.assertProjectMembership(userId, task.projectId);
    const members = await this.prisma.projectMember.findMany({
      where: { organizationId, projectId: task.projectId },
      select: { userId: true, orgMember: { select: { user: { select: { name: true } } } } },
      take: 100,
    });
    return members.map((entry) => ({ id: entry.userId, name: entry.orgMember.user.name }));
  }
}
