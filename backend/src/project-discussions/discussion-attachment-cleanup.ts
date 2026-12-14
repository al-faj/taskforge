import { Logger } from '@nestjs/common';
import { DiscussionAttachmentState } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DiscussionAttachmentStorage } from './discussion-attachment-storage.js';

const GRACE_MS = 5 * 60_000;
const DELETED_RETENTION_MS = 24 * 60 * 60_000;
const BATCH = 8;
type Candidate = { id: string; objectKey: string };

/** Bounded, idempotent sweep. Only terminal rows are removed from private storage. */
export class DiscussionAttachmentCleanup {
  private readonly logger = new Logger(DiscussionAttachmentCleanup.name);
  private running = false;
  constructor(private readonly prisma: PrismaService, private readonly storage: Pick<DiscussionAttachmentStorage, 'remove'>) {}

  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let removed = 0;
    let failed = 0;
    try {
      const now = new Date();
      const grace = new Date(now.getTime() - GRACE_MS);
      const deletedBefore = new Date(now.getTime() - DELETED_RETENTION_MS);
      // Claim rows atomically against READY->ATTACHED. Never delete a live parent,
      // archived project, or unexpired in-flight upload. No network IO in a DB transaction.
      const candidates = await this.prisma.$queryRaw<Candidate[]>`
        WITH eligible AS (
          SELECT a."id" FROM "DiscussionAttachment" a
          WHERE (a."state" = 'READY' AND a."expiresAt" <= ${now})
             OR (a."state" IN ('PENDING_UPLOAD','DELETE_PENDING') AND a."expiresAt" <= ${grace})
             OR (a."state" = 'ATTACHED' AND (
                (a."kind" = 'GENERAL' AND EXISTS (SELECT 1 FROM "ProjectGeneralMessage" g WHERE g."id" = a."generalMessageId" AND g."organizationId" = a."organizationId" AND g."projectId" = a."projectId" AND g."deletedAt" <= ${deletedBefore}))
                OR (a."kind" = 'ANNOUNCEMENT' AND EXISTS (SELECT 1 FROM "ProjectAnnouncement" n WHERE n."id" = a."announcementId" AND n."organizationId" = a."organizationId" AND n."projectId" = a."projectId" AND n."deletedAt" <= ${deletedBefore}))
                OR (a."kind" = 'TASK' AND EXISTS (SELECT 1 FROM "TaskComment" c JOIN "Task" t ON t."id" = c."taskId" AND t."organizationId" = c."organizationId" WHERE c."id" = a."taskCommentId" AND c."organizationId" = a."organizationId" AND c."taskId" = a."taskId" AND t."projectId" = a."projectId" AND (c."deletedAt" <= ${deletedBefore} OR t."deletedAt" <= ${deletedBefore})))
             ))
          ORDER BY a."updatedAt", a."id" LIMIT ${BATCH} FOR UPDATE OF a SKIP LOCKED
        )
        UPDATE "DiscussionAttachment" a SET "state" = 'DELETE_PENDING', "expiresAt" = ${now}, "updatedAt" = ${now}, "slot" = NULL,
          "generalMessageId" = NULL, "taskCommentId" = NULL, "announcementId" = NULL
        FROM eligible WHERE a."id" = eligible."id" RETURNING a."id", a."objectKey"`;
      // A crash leaves terminal metadata for retry after the grace window. Keys are never reused.
      for (const candidate of candidates) {
        try {
          await this.storage.remove(candidate.objectKey);
          const result = await this.prisma.discussionAttachment.deleteMany({ where: { id: candidate.id, objectKey: candidate.objectKey, state: DiscussionAttachmentState.DELETE_PENDING } });
          removed += result.count;
        } catch { failed += 1; }
      }
    } catch { failed += 1; }
    finally { this.running = false; }
    if (failed) this.logger.warn({ event: 'discussion_attachment.cleanup_failure', count: failed });
    return removed;
  }
}
