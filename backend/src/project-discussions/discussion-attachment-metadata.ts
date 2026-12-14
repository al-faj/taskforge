import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DiscussionAttachmentKind, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AttachmentSession } from './discussion-attachment-stage.js';
import { validateAttachmentMetadata, validAttachmentIds } from './discussion-attachment-policy.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invalid = () => new BadRequestException('Invalid attachment selection');
const missing = () => new NotFoundException('Attachment not found');

type MetadataRow = { id: string; parentId: string; fileName: string; contentType: string; sizeBytes: number; slot: number };

export class DiscussionAttachmentMetadataReader {
  constructor(private readonly prisma: PrismaService) {}

  async list(session: AttachmentSession, organizationId: string, projectId: string, kind: unknown, rawIds: unknown): Promise<MetadataRow[]> {
    if (!ID.test(organizationId) || !ID.test(projectId) || !Object.values(DiscussionAttachmentKind).some(value => value === kind) || typeof rawIds !== 'string' || rawIds.length > 1850) throw invalid();
    const parentIds = rawIds.split(',');
    if (parentIds.length > 50 || parentIds.some(id => !ID.test(id)) || new Set(parentIds).size !== parentIds.length) throw invalid();
    if (!ID.test(session.userId) || !Number.isSafeInteger(session.authVersion) || session.authVersion < 0 || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) throw missing();
    const rows = await this.prisma.$queryRaw<MetadataRow[]>`
      SELECT a."id", a."fileName", a."contentType", a."sizeBytes", COALESCE(a."generalMessageId", a."taskCommentId", a."announcementId") AS "parentId", a."slot"
      FROM "DiscussionAttachment" a
      JOIN "User" u ON u."id" = ${session.userId} AND u."authVersion" = ${session.authVersion}
      JOIN "Project" p ON p."id" = a."projectId" AND p."organizationId" = a."organizationId" AND p."status" = 'ACTIVE'
      JOIN "OrganizationMember" m ON m."organizationId" = a."organizationId" AND m."userId" = u."id"
      WHERE a."kind"::text = ${kind} AND COALESCE(a."generalMessageId", a."taskCommentId", a."announcementId") IN (${Prisma.join(parentIds)}) AND a."organizationId" = ${organizationId} AND a."projectId" = ${projectId}
        AND a."state" = 'ATTACHED' AND a."sha256" IS NOT NULL
        AND m."role" IN ('ADMIN','MANAGER','EMPLOYEE')
        AND (m."role" = 'ADMIN' OR EXISTS (SELECT 1 FROM "ProjectMember" pm WHERE pm."organizationId" = a."organizationId" AND pm."projectId" = a."projectId" AND pm."userId" = u."id"))
        AND ((a."kind" = 'GENERAL' AND EXISTS (SELECT 1 FROM "ProjectGeneralMessage" g WHERE g."id" = a."generalMessageId" AND g."organizationId" = a."organizationId" AND g."projectId" = a."projectId" AND g."deletedAt" IS NULL))
          OR (a."kind" = 'ANNOUNCEMENT' AND EXISTS (SELECT 1 FROM "ProjectAnnouncement" n WHERE n."id" = a."announcementId" AND n."organizationId" = a."organizationId" AND n."projectId" = a."projectId" AND n."deletedAt" IS NULL))
          OR (a."kind" = 'TASK' AND EXISTS (SELECT 1 FROM "TaskComment" c JOIN "Task" t ON t."id" = c."taskId" AND t."organizationId" = c."organizationId" WHERE c."id" = a."taskCommentId" AND c."organizationId" = a."organizationId" AND c."taskId" = a."taskId" AND t."projectId" = a."projectId" AND c."deletedAt" IS NULL AND t."deletedAt" IS NULL)))
      ORDER BY "parentId", a."slot" LIMIT 250`;
    if (session.expiresAt <= Date.now()) throw missing();
    // Explicit projection: never serialize object keys, digests or uploader data.
    return rows.map(({ id, parentId, fileName, contentType, sizeBytes, slot }) => {
      if (!validAttachmentIds([id]) || !parentIds.includes(parentId) || !validateAttachmentMetadata(fileName, contentType, sizeBytes) || !Number.isInteger(slot) || slot < 1 || slot > 5) throw missing();
      return { id, parentId, fileName, contentType, sizeBytes, slot };
    });
  }
}
