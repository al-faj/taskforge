import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DiscussionAttachmentKind, DiscussionAttachmentState, AnnouncementPriority, Prisma, ProjectStatus, Role } from '@prisma/client';
import { containsUnsupportedControlCharacters, unicodeCodePointLength } from '../common/validation/input-validation.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { bindReadyDiscussionAttachments } from './discussion-attachment-lifecycle.js';
import { discussionAttachmentsEnabled, selectedDiscussionAttachments } from './discussion-attachment-selection.js';
import { decodeAnnouncementCursor, encodeAnnouncementCursor } from './project-announcement.cursor.js';
import type {
  CreateProjectAnnouncementInput,
  DeleteProjectAnnouncementInput,
  ProjectAnnouncementsInput,
  SetProjectAnnouncementPinInput,
  UpdateProjectAnnouncementInput,
} from './project-announcement.input.js';

const TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 3_000,
  timeout: 10_000,
};

type LockedAnnouncement = {
  id: string;
  authorId: string;
  title: string;
  body: string;
  priority: AnnouncementPriority;
  pinned: boolean;
};

@Injectable()
export class ProjectAnnouncementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * ADMIN follows the existing organization-wide project discussion policy.
   * MANAGER and EMPLOYEE must hold a current project membership. Writes are
   * limited to ADMIN and project-member MANAGER.
   */
  private async access(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    projectId: string,
    write = false,
  ): Promise<Role> {
    const denied = () => new ForbiddenException('Project announcement access denied');
    const projects = await tx.$queryRaw<{ status: ProjectStatus }[]>`
      SELECT "status" FROM "Project"
      WHERE "id" = ${projectId} AND "organizationId" = ${organizationId}
      FOR SHARE
    `;
    if (projects.length !== 1 || projects[0]!.status !== ProjectStatus.ACTIVE) throw denied();

    const memberships = await tx.$queryRaw<{ role: Role }[]>`
      SELECT "role" FROM "OrganizationMember"
      WHERE "organizationId" = ${organizationId} AND "userId" = ${userId}
      FOR SHARE
    `;
    if (memberships.length !== 1) throw denied();
    const role = memberships[0]!.role;

    if (role !== Role.ADMIN) {
      const projectMemberships = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ProjectMember"
        WHERE "organizationId" = ${organizationId}
          AND "projectId" = ${projectId}
          AND "userId" = ${userId}
        FOR SHARE
      `;
      if (projectMemberships.length !== 1) throw denied();
    }
    if (write && role !== Role.ADMIN && role !== Role.MANAGER) throw denied();
    return role;
  }

  private normalizedText(value: string, max: number, multiline: boolean): string | null {
    const trimmed = value.trim();
    const length = unicodeCodePointLength(trimmed);
    if (
      length < 1 ||
      length > max ||
      containsUnsupportedControlCharacters(trimmed, multiline)
    ) {
      return null;
    }
    return trimmed;
  }

  async list(userId: string, input: ProjectAnnouncementsInput) {
    const { organizationId, projectId, first, after } = input;
    if (!Number.isInteger(first) || first < 1 || first > 50) {
      throw new BadRequestException('Announcement page size must be an integer between 1 and 50');
    }
    const cursor = after ? decodeAnnouncementCursor(after) : null;
    return this.prisma.$transaction(async (tx) => {
      await this.access(tx, userId, organizationId, projectId);
      const olderWithinGroup = cursor ? [
        { createdAt: { lt: new Date(cursor.createdAt) } },
        { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
      ] : [];
      const rows = await tx.projectAnnouncement.findMany({
        where: {
          organizationId,
          projectId,
          deletedAt: null,
          ...(cursor ? {
            OR: cursor.pinned
              ? [
                  { pinned: true, OR: olderWithinGroup },
                  { pinned: false },
                ]
              : [{ pinned: false, OR: olderWithinGroup }],
          } : {}),
        },
        orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: first + 1,
        include: { author: { select: { id: true, name: true } } },
      });
      const items = rows.slice(0, first);
      const last = items.at(-1);
      return {
        items,
        hasMore: rows.length > first,
        nextCursor: rows.length > first && last
          ? encodeAnnouncementCursor({
              pinned: last.pinned,
              createdAt: last.createdAt.toISOString(),
              id: last.id,
            })
          : null,
      };
    }, TRANSACTION);
  }

  async findOne(
    userId: string,
    organizationId: string,
    projectId: string,
    announcementId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.access(tx, userId, organizationId, projectId);
      const announcement = await tx.projectAnnouncement.findFirst({
        where: { id: announcementId, organizationId, projectId, deletedAt: null },
        include: { author: { select: { id: true, name: true } } },
      });
      if (!announcement) throw new NotFoundException('Announcement not found');
      return announcement;
    }, TRANSACTION);
  }

  async create(userId: string, input: CreateProjectAnnouncementInput) {
    const title = this.normalizedText(input.title, 120, false);
    if (title === null) throw new BadRequestException('Announcement title must be 1 to 120 valid characters');
    const attachmentIds = selectedDiscussionAttachments(input.attachmentIds);
    const body = attachmentIds.length && input.body.trim() === '' ? '' : this.normalizedText(input.body, 3000, true);
    if (body === null) throw new BadRequestException('Announcement body must be 1 to 3000 valid characters');
    if (!Object.values(AnnouncementPriority).includes(input.priority)) {
      throw new BadRequestException('Invalid announcement priority');
    }
    return this.prisma.$transaction(async (tx) => {
      await this.access(tx, userId, input.organizationId, input.projectId, true);
      const inserted = await tx.$executeRaw`
        INSERT INTO "ProjectAnnouncement" (
          "id", "organizationId", "projectId", "authorId", "title", "body",
          "priority", "pinned", "pinnedById", "createdAt", "updatedAt"
        ) VALUES (
          ${input.clientMutationId}, ${input.organizationId}, ${input.projectId}, ${userId},
          ${title}, ${body}, CAST(${input.priority} AS "AnnouncementPriority"),
          ${input.pinned}, ${input.pinned ? userId : null}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("id") DO NOTHING
      `;

      const announcement = await tx.projectAnnouncement.findFirst({
        where: {
          id: input.clientMutationId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          deletedAt: null,
        },
        include: { author: { select: { id: true, name: true } } },
      });
      if (!announcement) throw new BadRequestException('Invalid publication retry identifier');

      if (inserted === 0) {
        const exactRetry = announcement.authorId === userId &&
          announcement.title === title && announcement.body === body &&
          announcement.priority === input.priority && announcement.pinned === input.pinned;
        if (!exactRetry) throw new BadRequestException('Publication retry does not match the original announcement');
        if (discussionAttachmentsEnabled()) {
          const original = await tx.discussionAttachment.findMany({
            where: { organizationId: input.organizationId, projectId: input.projectId, announcementId: announcement.id,
              uploaderId: userId, kind: DiscussionAttachmentKind.ANNOUNCEMENT, state: DiscussionAttachmentState.ATTACHED },
            orderBy: { slot: 'asc' }, select: { id: true }, take: 5,
          });
          if (original.length !== attachmentIds.length || original.some((file, index) => file.id !== attachmentIds[index])) {
            throw new BadRequestException('Publication retry does not match the original announcement');
          }
        }
        return announcement;
      }

      if (attachmentIds.length) {
        await bindReadyDiscussionAttachments(tx, userId, {
          organizationId: input.organizationId, projectId: input.projectId, kind: DiscussionAttachmentKind.ANNOUNCEMENT,
        }, announcement.id, attachmentIds);
      }
      await this.notifications.createAnnouncementFanout(tx, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        announcementId: announcement.id,
        authorId: userId,
      });
      return announcement;
    }, TRANSACTION);
  }

  private async lockAnnouncement(
    tx: Prisma.TransactionClient,
    organizationId: string,
    projectId: string,
    announcementId: string,
  ): Promise<LockedAnnouncement> {
    const rows = await tx.$queryRaw<LockedAnnouncement[]>`
      SELECT "id", "authorId", "title", "body", "priority", "pinned"
      FROM "ProjectAnnouncement"
      WHERE "id" = ${announcementId}
        AND "organizationId" = ${organizationId}
        AND "projectId" = ${projectId}
        AND "deletedAt" IS NULL
      FOR UPDATE
    `;
    if (rows.length !== 1) throw new NotFoundException('Announcement not found');
    return rows[0]!;
  }

  private assertEditable(role: Role, actorId: string, authorId: string) {
    if (role === Role.MANAGER && actorId !== authorId) {
      throw new ForbiddenException('Managers may only edit or remove their own announcements');
    }
  }

  async update(userId: string, input: UpdateProjectAnnouncementInput) {
    if (input.title === undefined && input.body === undefined && input.priority === undefined) {
      throw new BadRequestException('At least one announcement field must be updated');
    }
    const title = input.title === undefined ? undefined : this.normalizedText(input.title, 120, false);
    if (title === null) throw new BadRequestException('Announcement title must be 1 to 120 valid characters');
    const body = input.body === undefined ? undefined : this.normalizedText(input.body, 3000, true);
    if (body === null) throw new BadRequestException('Announcement body must be 1 to 3000 valid characters');
    if (input.priority !== undefined && !Object.values(AnnouncementPriority).includes(input.priority)) {
      throw new BadRequestException('Invalid announcement priority');
    }
    return this.prisma.$transaction(async (tx) => {
      const role = await this.access(tx, userId, input.organizationId, input.projectId, true);
      const current = await this.lockAnnouncement(tx, input.organizationId, input.projectId, input.announcementId);
      this.assertEditable(role, userId, current.authorId);
      const changed = (title !== undefined && title !== current.title) ||
        (body !== undefined && body !== current.body) ||
        (input.priority !== undefined && input.priority !== current.priority);
      if (changed) {
        const result = await tx.projectAnnouncement.updateMany({
          where: {
            id: input.announcementId,
            organizationId: input.organizationId,
            projectId: input.projectId,
            deletedAt: null,
          },
          data: {
            ...(title !== undefined ? { title } : {}),
            ...(body !== undefined ? { body } : {}),
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            editedById: userId,
          },
        });
        if (result.count !== 1) throw new NotFoundException('Announcement not found');
      }
      return tx.projectAnnouncement.findFirstOrThrow({
        where: {
          id: input.announcementId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          deletedAt: null,
        },
        include: { author: { select: { id: true, name: true } } },
      });
    }, TRANSACTION);
  }

  async setPinned(userId: string, input: SetProjectAnnouncementPinInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.access(tx, userId, input.organizationId, input.projectId, true);
      const current = await this.lockAnnouncement(tx, input.organizationId, input.projectId, input.announcementId);
      if (current.pinned !== input.pinned) {
        const result = await tx.projectAnnouncement.updateMany({
          where: {
            id: input.announcementId,
            organizationId: input.organizationId,
            projectId: input.projectId,
            deletedAt: null,
          },
          data: {
            pinned: input.pinned,
            pinnedById: input.pinned ? userId : null,
          },
        });
        if (result.count !== 1) throw new NotFoundException('Announcement not found');
      }
      return tx.projectAnnouncement.findFirstOrThrow({
        where: {
          id: input.announcementId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          deletedAt: null,
        },
        include: { author: { select: { id: true, name: true } } },
      });
    }, TRANSACTION);
  }

  async remove(userId: string, input: DeleteProjectAnnouncementInput) {
    return this.prisma.$transaction(async (tx) => {
      const role = await this.access(tx, userId, input.organizationId, input.projectId, true);
      const current = await this.lockAnnouncement(tx, input.organizationId, input.projectId, input.announcementId);
      this.assertEditable(role, userId, current.authorId);
      const result = await tx.projectAnnouncement.updateMany({
        where: {
          id: input.announcementId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          deletedAt: null,
        },
        data: {
          deletedAt: new Date(),
          deletedById: userId,
          pinned: false,
          pinnedById: null,
        },
      });
      if (result.count !== 1) throw new NotFoundException('Announcement not found');
      return true;
    }, TRANSACTION);
  }
}
