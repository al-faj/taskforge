import { BadRequestException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DiscussionAttachmentKind, DiscussionAttachmentState, type Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { validAttachmentIds } from './discussion-attachment-policy.js';
import type { AttachmentScope, AttachmentSession } from './discussion-attachment-stage.js';
import type { DiscussionAttachmentStorage } from './discussion-attachment-storage.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invalid = () => new BadRequestException('Invalid attachment selection');
const missing = () => new NotFoundException('Attachment not found');

/** Call only inside the authorized message CREATE transaction, for its newly created parent.
 * A failure MUST abort that transaction, including the parent creation and notifications.
 * Never use this to append files to an existing parent or accept a client-supplied owner. */
export async function bindReadyDiscussionAttachments(
  tx: Prisma.TransactionClient, uploaderId: string, scope: AttachmentScope,
  newParentId: string, attachmentIds: unknown,
): Promise<void> {
  if (!validAttachmentIds(attachmentIds)) throw invalid();
  if (attachmentIds.length === 0) return;
  if (!ID.test(newParentId) || !ID.test(uploaderId) || !ID.test(scope.organizationId) || !ID.test(scope.projectId) ||
      !Object.values(DiscussionAttachmentKind).includes(scope.kind) ||
      (scope.kind === DiscussionAttachmentKind.TASK ? typeof scope.taskId !== 'string' || !ID.test(scope.taskId) : scope.taskId !== undefined)) throw invalid();
  // Lock the authorization rows even when the existing parent service checked them earlier.
  const projects = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Project" WHERE "id" = ${scope.projectId} AND "organizationId" = ${scope.organizationId} AND "status" = 'ACTIVE' FOR SHARE`;
  if (projects.length !== 1) throw invalid();
  const roles = await tx.$queryRaw<{ role: string }[]>`SELECT "role" FROM "OrganizationMember" WHERE "organizationId" = ${scope.organizationId} AND "userId" = ${uploaderId} FOR SHARE`;
  const role = roles[0]?.role;
  if (roles.length !== 1 || (role !== 'ADMIN' && role !== 'MANAGER' && role !== 'EMPLOYEE') || (scope.kind === DiscussionAttachmentKind.ANNOUNCEMENT && role === 'EMPLOYEE')) throw invalid();
  if (role !== 'ADMIN') {
    const assigned = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "ProjectMember" WHERE "organizationId" = ${scope.organizationId} AND "projectId" = ${scope.projectId} AND "userId" = ${uploaderId} FOR SHARE`;
    if (assigned.length !== 1) throw invalid();
  }
  if (scope.kind === DiscussionAttachmentKind.TASK) {
    const live = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Task" WHERE "id" = ${scope.taskId} AND "organizationId" = ${scope.organizationId} AND "projectId" = ${scope.projectId} AND "deletedAt" IS NULL FOR SHARE`;
    if (live.length !== 1) throw invalid();
  }
  const target = scope.kind === DiscussionAttachmentKind.GENERAL ? { generalMessageId: newParentId }
    : scope.kind === DiscussionAttachmentKind.TASK ? { taskCommentId: newParentId } : { announcementId: newParentId };
  // Lock/update in a stable order while preserving the user's slot order.
  const ordered = attachmentIds.map((id, index) => ({ id, slot: index + 1 })).sort((a, b) => a.id.localeCompare(b.id));
  for (const { id, slot } of ordered) {
    const changed = await tx.discussionAttachment.updateMany({
      where: { id, uploaderId, organizationId: scope.organizationId, projectId: scope.projectId,
        kind: scope.kind, taskId: scope.taskId ?? null, state: DiscussionAttachmentState.READY,
        expiresAt: { gt: new Date() }, sha256: { not: null }, generalMessageId: null, taskCommentId: null, announcementId: null, slot: null },
      data: { ...target, slot, expiresAt: null, state: DiscussionAttachmentState.ATTACHED },
    });
    if (changed.count !== 1) throw invalid();
  }
}

type DownloadRow = { id: string; fileName: string; contentType: string; sizeBytes: number; objectKey: string; sha256: string };

/** Internal-only. HTTP caller must authenticate before invoking; no public storage URL is returned. */
export class DiscussionAttachmentReader {
  private readonly active = new Set<string>();
  constructor(private readonly prisma: PrismaService, private readonly storage: Pick<DiscussionAttachmentStorage, 'get'>) {}

  private async authorizedRow(session: AttachmentSession, organizationId: string, projectId: string, id: string): Promise<DownloadRow> {
    if (!ID.test(session.userId) || !ID.test(organizationId) || !ID.test(projectId) || !validAttachmentIds([id]) ||
        !Number.isSafeInteger(session.authVersion) || session.authVersion < 0 || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) throw missing();
    // One statement sees a consistent snapshot of identity, project access and live parent.
    const rows = await this.prisma.$queryRaw<DownloadRow[]>`
      SELECT a."id", a."fileName", a."contentType", a."sizeBytes", a."objectKey", a."sha256"
      FROM "DiscussionAttachment" a
      JOIN "User" u ON u."id" = ${session.userId} AND u."authVersion" = ${session.authVersion}
      JOIN "Project" p ON p."id" = a."projectId" AND p."organizationId" = a."organizationId" AND p."status" = 'ACTIVE'
      JOIN "OrganizationMember" m ON m."organizationId" = a."organizationId" AND m."userId" = u."id"
      WHERE a."id" = ${id} AND a."organizationId" = ${organizationId} AND a."projectId" = ${projectId}
        AND a."state" = 'ATTACHED' AND a."sha256" IS NOT NULL
        AND m."role" IN ('ADMIN','MANAGER','EMPLOYEE')
        AND (m."role" = 'ADMIN' OR EXISTS (SELECT 1 FROM "ProjectMember" pm WHERE pm."organizationId" = a."organizationId" AND pm."projectId" = a."projectId" AND pm."userId" = u."id"))
        AND ((a."kind" = 'GENERAL' AND EXISTS (SELECT 1 FROM "ProjectGeneralMessage" g WHERE g."id" = a."generalMessageId" AND g."organizationId" = a."organizationId" AND g."projectId" = a."projectId" AND g."deletedAt" IS NULL))
          OR (a."kind" = 'ANNOUNCEMENT' AND EXISTS (SELECT 1 FROM "ProjectAnnouncement" n WHERE n."id" = a."announcementId" AND n."organizationId" = a."organizationId" AND n."projectId" = a."projectId" AND n."deletedAt" IS NULL))
          OR (a."kind" = 'TASK' AND EXISTS (SELECT 1 FROM "TaskComment" c JOIN "Task" t ON t."id" = c."taskId" AND t."organizationId" = c."organizationId" WHERE c."id" = a."taskCommentId" AND c."organizationId" = a."organizationId" AND c."taskId" = a."taskId" AND t."projectId" = a."projectId" AND c."deletedAt" IS NULL AND t."deletedAt" IS NULL)))`;
    if (rows.length !== 1 || session.expiresAt <= Date.now()) throw missing();
    return rows[0]!;
  }

  async read(session: AttachmentSession, organizationId: string, projectId: string, id: string) {
    session = { ...session };
    if (this.active.size >= 2 || this.active.has(session.userId)) throw new HttpException('Attachment download limit reached', HttpStatus.TOO_MANY_REQUESTS);
    this.active.add(session.userId);
    try {
      const initial = await this.authorizedRow(session, organizationId, projectId, id);
      const bytes = await this.storage.get(initial.objectKey, initial.sizeBytes, initial.sha256).catch(() => { throw new ServiceUnavailableException('Attachment temporarily unavailable'); });
      const current = await this.authorizedRow(session, organizationId, projectId, id);
      if (initial.objectKey !== current.objectKey || initial.sha256 !== current.sha256 || initial.sizeBytes !== current.sizeBytes || initial.contentType !== current.contentType || initial.fileName !== current.fileName) throw missing();
      return { bytes, fileName: current.fileName, contentType: current.contentType, sizeBytes: current.sizeBytes };
    } finally { this.active.delete(session.userId); }
  }
}
