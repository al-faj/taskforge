import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { NotificationType, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { MarkAllNotificationsReadInput } from './dto/mark-all-notifications-read.input.js';
import { MarkNotificationReadInput } from './dto/mark-notification-read.input.js';
import { NotificationsPaginationInput } from './dto/notifications-pagination.input.js';
import {
  decodeNotificationCursor,
  encodeNotificationCursor,
} from './notifications-cursor.js';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async createForRecipient(
    tx: Prisma.TransactionClient,
    input: {
      organizationId: string;
      recipientId: string;
      taskId: string;
      type: NotificationType;
      message: string;
    },
  ) {
    const {
      organizationId,
      recipientId,
      taskId,
      type,
      message,
    } = input;

    const membership = await tx.organizationMember.findUnique({
      where: {
        userId_organizationId: {
          userId: recipientId,
          organizationId,
        },
      },
      select: { userId: true },
    });

    if (!membership) {
      throw new ForbiddenException(
        'Notification recipient must belong to the organization',
      );
    }

    return tx.notification.create({
      data: {
        organizationId,
        recipientId,
        taskId,
        type,
        message,
      },
    });
  }

  private async assertOrganizationMembership(
    userId: string,
    organizationId: string,
  ) {
    const membership = await this.prisma.organizationMember.findUnique({
      where: {
        userId_organizationId: { userId, organizationId },
      },
      select: { role: true },
    });

    if (!membership) {
      throw new ForbiddenException(
        'You are not a member of this organization',
      );
    }
    return membership.role;
  }

  // General notifications are scoped twice: to a live message and to a project
  // still readable by the recipient. Organization membership is checked first.
  private visibleGeneral(userId: string, organizationId: string, role: Role) {
    return {
      deletedAt: null,
      project: {
        organizationId,
        status: 'ACTIVE' as const,
        ...(role === Role.ADMIN ? {} : { members: { some: { userId, organizationId } } }),
      },
    };
  }

  private visibleAny(userId: string, organizationId: string, role: Role) {
    return { OR: [
      { taskId: { not: null }, task: this.visibleTask(userId, organizationId, role) },
      { generalMessageId: { not: null }, generalMessage: this.visibleGeneral(userId, organizationId, role) },
      { announcementId: { not: null }, announcement: this.visibleAnnouncement(userId, organizationId, role) },
    ] };
  }

  // Called in the same transaction that writes the General message. No
  // notification exists if the discussion write rolls back.
  async createGeneralForRecipient(tx: Prisma.TransactionClient, input: {
    organizationId: string; projectId: string; messageId: string;
    recipientId: string; type: NotificationType; message: string;
  }) {
    if (input.type !== NotificationType.PROJECT_GENERAL_MENTION &&
        input.type !== NotificationType.PROJECT_GENERAL_REPLY) {
      throw new BadRequestException('Invalid discussion notification type');
    }
    const member = await tx.organizationMember.findUnique({
      where: { userId_organizationId: {
        userId: input.recipientId, organizationId: input.organizationId,
      } }, select: { role: true },
    });
    if (!member) return null; // Revoked recipients must not block sending.
    if (member.role !== Role.ADMIN) {
      const projectMember = await tx.projectMember.findUnique({
        where: { projectId_userId: { projectId: input.projectId, userId: input.recipientId } },
        select: { id: true },
      });
      if (!projectMember) return null;
    }
    return tx.notification.create({ data: {
      organizationId: input.organizationId,
      recipientId: input.recipientId,
      taskId: null,
      projectId: input.projectId,
      generalMessageId: input.messageId,
      type: input.type,
      message: input.message,
    } });
  }

  /**
   * Publishes one generic notification per currently eligible recipient in a
   * single set-based statement. Membership rows are share-locked first so a
   * concurrent revoke cannot race the fan-out. The author is excluded and the
   * database uniqueness constraint makes retries harmless.
   */
  async createAnnouncementFanout(tx: Prisma.TransactionClient, input: {
    organizationId: string;
    projectId: string;
    announcementId: string;
    authorId: string;
  }) {
    await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM (
        SELECT om."id"
        FROM "OrganizationMember" om
        WHERE om."organizationId" = ${input.organizationId}
          AND om."role" = 'ADMIN'
          AND om."userId" <> ${input.authorId}
        FOR SHARE OF om
      ) locked_admins
    `;
    await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM (
        SELECT pm."id"
        FROM "ProjectMember" pm
        INNER JOIN "OrganizationMember" om
          ON om."organizationId" = pm."organizationId"
          AND om."userId" = pm."userId"
        WHERE pm."organizationId" = ${input.organizationId}
          AND pm."projectId" = ${input.projectId}
          AND pm."userId" <> ${input.authorId}
        FOR SHARE OF pm, om
      ) locked_project_members
    `;
    return tx.$executeRaw`
      INSERT INTO "Notification" (
        "id", "organizationId", "recipientId", "taskId", "projectId",
        "generalMessageId", "announcementId", "type", "message", "createdAt"
      )
      SELECT gen_random_uuid()::text, ${input.organizationId}, recipients."userId",
        NULL, ${input.projectId}, NULL, ${input.announcementId},
        CAST('PROJECT_ANNOUNCEMENT' AS "NotificationType"),
        'A new project announcement was published', CURRENT_TIMESTAMP
      FROM (
        SELECT om."userId"
        FROM "OrganizationMember" om
        WHERE om."organizationId" = ${input.organizationId}
          AND om."role" = 'ADMIN'
        UNION
        SELECT pm."userId"
        FROM "ProjectMember" pm
        INNER JOIN "OrganizationMember" om
          ON om."organizationId" = pm."organizationId"
          AND om."userId" = pm."userId"
        WHERE pm."organizationId" = ${input.organizationId}
          AND pm."projectId" = ${input.projectId}
      ) recipients
      WHERE recipients."userId" <> ${input.authorId}
      ON CONFLICT ("announcementId", "recipientId") DO NOTHING
    `;
  }

  async findDiscussionNotifications(userId: string, input: NotificationsPaginationInput) {
    const { organizationId, first, after } = input;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new BadRequestException('Page size must be an integer between 1 and 100');
    }
    const role = await this.assertOrganizationMembership(userId, organizationId);
    const cursor = after ? decodeNotificationCursor(after) : null;
    const rows = await this.prisma.notification.findMany({
      where: {
        recipientId: userId, organizationId, taskId: null,
        type: { in: [NotificationType.PROJECT_GENERAL_MENTION, NotificationType.PROJECT_GENERAL_REPLY] },
        generalMessage: this.visibleGeneral(userId, organizationId, role),
        ...(cursor ? { OR: [
          { createdAt: { lt: new Date(cursor.createdAt) } },
          { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
        ] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: first + 1,
      include: { generalMessage: { select: { parentId: true } } },
    });
    const items = rows.slice(0, first).map(row => ({
      ...row, parentMessageId: row.generalMessage?.parentId ?? null,
    }));
    const last = items.at(-1);
    return {
      items, hasMore: rows.length > first,
      nextCursor: rows.length > first && last ? encodeNotificationCursor({
        createdAt: last.createdAt.toISOString(), id: last.id,
      }) : null,
    };
  }

  private visibleTask(userId: string, organizationId: string, role: Role) {
    return role === Role.ADMIN
      ? { deletedAt: null }
      : { deletedAt: null, project: { members: { some: { userId, organizationId } } } };
  }

  private visibleAnnouncement(userId: string, organizationId: string, role: Role) {
    return {
      deletedAt: null,
      project: {
        organizationId,
        status: 'ACTIVE' as const,
        ...(role === Role.ADMIN ? {} : { members: { some: { userId, organizationId } } }),
      },
    };
  }

  // The database is the source of truth for streams. This also works when the
  // writer and the connected client are served by different API instances.
  async streamChanges(userId: string, after: { createdAt: Date; id: string }) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId }, select: { organizationId: true, role: true },
    });
    if (memberships.length === 0) return [];
    return this.prisma.notification.findMany({
      where: {
        recipientId: userId,
        OR: memberships.map(({ organizationId, role }) => ({
          organizationId,
          ...this.visibleAny(userId, organizationId, role),
        })),
        AND: [{ OR: [
          { createdAt: { gt: after.createdAt } },
          { createdAt: after.createdAt, id: { gt: after.id } },
        ] }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
      select: { id: true, createdAt: true },
    });
  }

  async findMyNotifications(
    userId: string,
    input: NotificationsPaginationInput,
  ) {
    const { organizationId, first, after } = input;

    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new BadRequestException('Page size must be an integer between 1 and 100');
    }

    const role = await this.assertOrganizationMembership(userId, organizationId);

    const cursor = after ? decodeNotificationCursor(after) : null;

    const notifications = await this.prisma.notification.findMany({
      where: {
        recipientId: userId,
        organizationId,
        AND: [
          this.visibleAny(userId, organizationId, role),
          ...(cursor ? [{ OR: [
            { createdAt: { lt: new Date(cursor.createdAt) } },
            {
              createdAt: new Date(cursor.createdAt),
              id: { lt: cursor.id },
            },
          ] }] : []),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: first + 1,
    });

    const hasMore = notifications.length > first;
    const items = notifications.slice(0, first);
    const lastItem = items.at(-1);

    return {
      items,
      hasMore,
      nextCursor:
        hasMore && lastItem
          ? encodeNotificationCursor({
              createdAt: lastItem.createdAt.toISOString(),
              id: lastItem.id,
            })
          : null,
    };
  }

  async unreadCount(userId: string, organizationId: string) {
    const role = await this.assertOrganizationMembership(userId, organizationId);

    return this.prisma.notification.count({
      where: {
        recipientId: userId,
        organizationId,
        ...this.visibleAny(userId, organizationId, role),
        readAt: null,
      },
    });
  }

  async markAsRead(
    userId: string,
    input: MarkNotificationReadInput,
  ) {
    const { organizationId, notificationId } = input;

    const role = await this.assertOrganizationMembership(userId, organizationId);

    const result = await this.prisma.notification.updateMany({
      where: {
        id: notificationId,
        recipientId: userId,
        organizationId,
        ...this.visibleAny(userId, organizationId, role),
        readAt: null,
      },
      data: {
        readAt: new Date(),
      },
    });

    if (result.count === 0) {
      const notification = await this.prisma.notification.findFirst({
        where: {
          id: notificationId,
          recipientId: userId,
          organizationId,
          ...this.visibleAny(userId, organizationId, role),
        },
        select: { id: true },
      });

      if (!notification) {
        throw new NotFoundException('Notification not found');
      }
    }

    return this.prisma.notification.findFirstOrThrow({
      where: {
        id: notificationId,
        recipientId: userId,
        organizationId,
        ...this.visibleAny(userId, organizationId, role),
      },
    });
  }

  async markAllAsRead(
    userId: string,
    input: MarkAllNotificationsReadInput,
  ) {
    const { organizationId } = input;

    const role = await this.assertOrganizationMembership(userId, organizationId);

    const result = await this.prisma.notification.updateMany({
      where: {
        recipientId: userId,
        organizationId,
        ...this.visibleAny(userId, organizationId, role),
        readAt: null,
      },
      data: {
        readAt: new Date(),
      },
    });

    return result.count;
  }
}
