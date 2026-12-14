import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DiscussionAttachmentKind, NotificationType, Prisma, ProjectStatus, Role } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { containsUnsupportedControlCharacters } from '../common/validation/input-validation.js';
import { bindReadyDiscussionAttachments } from './discussion-attachment-lifecycle.js';
import { selectedDiscussionAttachments } from './discussion-attachment-selection.js';
import { decodeGeneralCursor, encodeGeneralCursor } from './project-general.cursor.js';
import type { CreateProjectGeneralMessageInput, ProjectGeneralMessagesInput } from './project-general.graphql.js';

// Locks prevent project archiving or membership revocation during an operation.
// Every operation re-checks authorization server-side. Client selectors are not a boundary.
const TRANSACTION = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 3000, timeout: 10000 };

@Injectable()
export class ProjectGeneralService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  private async access(tx: Prisma.TransactionClient, userId: string, organizationId: string, projectId: string): Promise<Role> {
    const denied = () => new ForbiddenException('Project discussion access denied');
    const project = await tx.$queryRaw<{ status: ProjectStatus }[]>`
      SELECT "status" FROM "Project"
      WHERE "id" = ${projectId} AND "organizationId" = ${organizationId}
      FOR SHARE
    `;
    if (project.length !== 1 || project[0]!.status !== ProjectStatus.ACTIVE) throw denied();
    const member = await tx.$queryRaw<{ role: Role }[]>`
      SELECT "role" FROM "OrganizationMember"
      WHERE "organizationId" = ${organizationId} AND "userId" = ${userId}
      FOR SHARE
    `;
    if (member.length !== 1) throw denied();
    const role = member[0]!.role;
    if (role !== Role.ADMIN) {
      const projectMember = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ProjectMember"
        WHERE "organizationId" = ${organizationId}
          AND "projectId" = ${projectId}
          AND "userId" = ${userId}
        FOR SHARE
      `;
      if (projectMember.length !== 1) throw denied();
    }
    return role;
  }

  async list(userId: string, input: ProjectGeneralMessagesInput) {
    const { organizationId, projectId, first, after, parentMessageId } = input;
    if (!Number.isInteger(first) || first < 1 || first > 100) throw new BadRequestException('Invalid discussion page size');
    const cursor = after ? decodeGeneralCursor(after) : null;
    return this.prisma.$transaction(async tx => {
      await this.access(tx, userId, organizationId, projectId);
      if (parentMessageId) {
        const parent = await tx.projectGeneralMessage.findFirst({
          where: { id: parentMessageId, organizationId, projectId, parentId: null },
          select: { id: true },
        });
        if (!parent) throw new NotFoundException('Discussion message not found');
      }
      const rows = await tx.projectGeneralMessage.findMany({
        where: {
          organizationId, projectId, parentId: parentMessageId ?? null,
          ...(cursor ? { OR: [
            { createdAt: { lt: new Date(cursor.createdAt) } },
            { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
          ] } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: first + 1,
        include: {
          author: { select: { id: true, name: true } },
          _count: { select: { replies: true } },
        },
      });
      const hasMore = rows.length > first;
      const selected = rows.slice(0, first);
      const oldest = selected.at(-1);
      return {
        items: selected.reverse().map(message => ({
          ...message,
          replyCount: message._count?.replies ?? 0,
          content: message.deletedAt ? '[Message removed]' : message.content,
          mentionedUserIds: message.deletedAt ? [] : (message.mentionedUserIds ?? []),
        })),
        hasMore,
        nextCursor: hasMore && oldest ? encodeGeneralCursor({ createdAt: oldest.createdAt.toISOString(), id: oldest.id }) : null,
      };
    }, TRANSACTION);
  }

  /** Directory of eligible project members. Authorization runs before member lookup. */
  async mentionCandidates(userId: string, organizationId: string, projectId: string) {
    return this.prisma.$transaction(async tx => {
      await this.access(tx, userId, organizationId, projectId);
      const users = await tx.projectMember.findMany({
        where: { organizationId, projectId },
        select: { userId: true, orgMember: { select: { user: { select: { name: true } } } } },
        orderBy: { userId: 'asc' },
        take: 100,
      });
      return users.map(entry => ({ id: entry.userId, name: entry.orgMember.user.name }));
    }, TRANSACTION);
  }

  async create(userId: string, input: CreateProjectGeneralMessageInput) {
    const attachmentIds = selectedDiscussionAttachments(input.attachmentIds);
    const content = input.content.trim();
    if ((!content && attachmentIds.length === 0) || content.length > 5000 || containsUnsupportedControlCharacters(content, true)) {
      throw new BadRequestException('Message must be 1 to 5000 valid characters');
    }
    const supplied = input.mentionedUserIds ?? [];
    if (!Array.isArray(supplied) || supplied.length > 10 ||
      supplied.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
      throw new BadRequestException('Invalid mentioned members');
    }
    const mentionedUserIds = [...new Set(supplied)];
    return this.prisma.$transaction(async tx => {
      await this.access(tx, userId, input.organizationId, input.projectId);
      let parentAuthorId: string | null = null;
      if (mentionedUserIds.length > 0) {
        const members = await tx.projectMember.findMany({
          where: { organizationId: input.organizationId, projectId: input.projectId,
            userId: { in: mentionedUserIds } },
          select: { userId: true, orgMember: { select: { user: { select: { name: true } } } } },
        });
        if (members.length !== mentionedUserIds.length) {
          throw new BadRequestException('Mentions must be project members');
        }
        for (const member of members) {
          const name = member.orgMember.user.name;
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (!new RegExp(`(^|[\\s(])@${escaped}(?=$|[\\s.,!?;:)])`, 'u').test(content)) {
            throw new BadRequestException('Mention name and member identity must match');
          }
        }
      }
      if (input.parentId) {
        // Locks ensure a concurrent soft-delete cannot race this reply creation.
        // One-level threads only: a reply cannot itself have replies.
        const parentRows = await tx.$queryRaw<{ id: string; authorId: string }[]>`
          SELECT "id", "authorId" FROM "ProjectGeneralMessage"
          WHERE "id" = ${input.parentId}
            AND "organizationId" = ${input.organizationId}
            AND "projectId" = ${input.projectId}
            AND "parentId" IS NULL
            AND "deletedAt" IS NULL
          FOR SHARE
        `;
        if (parentRows.length !== 1) throw new NotFoundException('Discussion message not found');
        parentAuthorId = parentRows[0]!.authorId;
      }
      const created = await tx.projectGeneralMessage.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          authorId: userId,
          content,
          ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
          ...(input.parentId ? { parentId: input.parentId } : {}),
        },
        include: { author: { select: { id: true, name: true } } },
      });
      if (attachmentIds.length) {
        await bindReadyDiscussionAttachments(tx, userId, {
          organizationId: input.organizationId, projectId: input.projectId, kind: DiscussionAttachmentKind.GENERAL,
        }, created.id, attachmentIds);
      }
      // One alert per recipient. A mention takes priority over a reply.
      // Self notifications are deliberately suppressed.
      const recipientTypes = new Map<string, NotificationType>();
      if (parentAuthorId && parentAuthorId !== userId) {
        recipientTypes.set(parentAuthorId, NotificationType.PROJECT_GENERAL_REPLY);
      }
      for (const recipientId of mentionedUserIds) {
        if (recipientId !== userId) {
          recipientTypes.set(recipientId, NotificationType.PROJECT_GENERAL_MENTION);
        }
      }
      for (const [recipientId, type] of recipientTypes) {
        await this.notifications.createGeneralForRecipient(tx, {
          organizationId: input.organizationId, projectId: input.projectId,
          messageId: created.id, recipientId, type,
          message: type === NotificationType.PROJECT_GENERAL_MENTION
            ? 'You were mentioned in # General'
            : 'Someone replied to your # General message',
        });
      }
      return created;
    }, TRANSACTION);
  }

  /** Permission-checked, idempotent project moderator pin/unpin operation. */
  async setPinned(userId: string, organizationId: string, projectId: string, messageId: string, pinned: boolean) {
    return this.prisma.$transaction(async tx => {
      const role = await this.access(tx, userId, organizationId, projectId);
      if (role !== Role.ADMIN && role !== Role.MANAGER) {
        throw new ForbiddenException('Only project moderators may pin messages');
      }
      // Lock the specific message, so concurrent pin, unpin and delete operations
      // serialize and a deleted message cannot be pinned.
      const rows = await tx.$queryRaw<{ id: string; pinnedAt: Date | null }[]>`
        SELECT "id", "pinnedAt" FROM "ProjectGeneralMessage"
        WHERE "id" = ${messageId} AND "organizationId" = ${organizationId}
          AND "projectId" = ${projectId} AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      if (rows.length !== 1) throw new NotFoundException('Discussion message not found');
      if (Boolean(rows[0]!.pinnedAt) !== pinned) {
        const updated = await tx.projectGeneralMessage.updateMany({
          where: { id: messageId, organizationId, projectId, deletedAt: null },
          data: {
            pinnedAt: pinned ? new Date() : null,
            pinnedById: pinned ? userId : null,
          },
        });
        if (updated.count !== 1) throw new NotFoundException('Discussion message not found');
      }
      return tx.projectGeneralMessage.findFirstOrThrow({
        where: { id: messageId, organizationId, projectId, deletedAt: null },
        include: { author: { select: { id: true, name: true } } },
      });
    }, TRANSACTION);
  }

  async pinned(userId: string, organizationId: string, projectId: string) {
    return this.prisma.$transaction(async tx => {
      await this.access(tx, userId, organizationId, projectId);
      return tx.projectGeneralMessage.findMany({
        where: { organizationId, projectId, deletedAt: null, pinnedAt: { not: null } },
        orderBy: [{ pinnedAt: 'desc' }, { id: 'desc' }],
        take: 25,
        include: { author: { select: { id: true, name: true } } },
      });
    }, TRANSACTION);
  }

  async remove(userId: string, organizationId: string, projectId: string, messageId: string) {
    return this.prisma.$transaction(async tx => {
      const role = await this.access(tx, userId, organizationId, projectId);
      const message = await tx.projectGeneralMessage.findFirst({
        where: { id: messageId, organizationId, projectId, deletedAt: null },
        select: { id: true, authorId: true },
      });
      if (!message) throw new NotFoundException('Discussion message not found');
      if (message.authorId !== userId && role === Role.EMPLOYEE) {
        throw new ForbiddenException('You can only remove your own messages');
      }
      const result = await tx.projectGeneralMessage.updateMany({
        where: { id: messageId, organizationId, projectId, deletedAt: null },
        data: { deletedAt: new Date(), deletedById: userId, pinnedAt: null, pinnedById: null, mentionedUserIds: [] },
      });
      if (result.count !== 1) throw new NotFoundException('Discussion message not found');
      return true;
    }, TRANSACTION);
  }
}
