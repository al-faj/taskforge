-- Additive metadata only. No existing rows are rewritten or deleted.
-- No file upload endpoint is enabled by this migration.
BEGIN;
CREATE TYPE "DiscussionAttachmentKind" AS ENUM ('GENERAL', 'TASK', 'ANNOUNCEMENT');
CREATE TYPE "DiscussionAttachmentState" AS ENUM ('PENDING_UPLOAD', 'READY', 'ATTACHED', 'DELETE_PENDING');
CREATE UNIQUE INDEX "GeneralMessage_attachment_scope_key" ON "ProjectGeneralMessage"("id", "organizationId", "projectId", "authorId");
CREATE UNIQUE INDEX "Announcement_attachment_scope_key" ON "ProjectAnnouncement"("id", "organizationId", "projectId", "authorId");
CREATE UNIQUE INDEX "TaskComment_attachment_scope_key" ON "TaskComment"("id", "organizationId", "taskId", "authorId");

CREATE TABLE "DiscussionAttachment" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "uploaderId" TEXT NOT NULL,
  "kind" "DiscussionAttachmentKind" NOT NULL,
  "state" "DiscussionAttachmentState" NOT NULL DEFAULT 'PENDING_UPLOAD',
  "taskId" TEXT,
  "generalMessageId" TEXT,
  "taskCommentId" TEXT,
  "announcementId" TEXT,
  "slot" INTEGER,
  "objectKey" VARCHAR(100) NOT NULL,
  "fileName" VARCHAR(240) NOT NULL,
  "contentType" VARCHAR(100) NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "sha256" VARCHAR(64),
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DiscussionAttachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DiscussionAttachment_size_chk" CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
  CONSTRAINT "DiscussionAttachment_name_chk" CHECK (octet_length("fileName") BETWEEN 1 AND 240),
  CONSTRAINT "DiscussionAttachment_mime_chk" CHECK ("contentType" IN (
    'image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  )),
  CONSTRAINT "DiscussionAttachment_key_chk" CHECK ("id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' AND "objectKey" = 'discussion-attachments/' || "id"),
  CONSTRAINT "DiscussionAttachment_digest_chk" CHECK (
    ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$') AND
    ("state" NOT IN ('READY','ATTACHED') OR "sha256" IS NOT NULL)
  ),
  CONSTRAINT "DiscussionAttachment_kind_chk" CHECK (("kind" = 'TASK') = ("taskId" IS NOT NULL)),
  CONSTRAINT "DiscussionAttachment_lifecycle_chk" CHECK (
    ("state" = 'ATTACHED' AND "expiresAt" IS NULL AND "slot" IS NOT NULL AND "slot" BETWEEN 1 AND 5 AND (
      ("kind" = 'GENERAL' AND "generalMessageId" IS NOT NULL AND "taskCommentId" IS NULL AND "announcementId" IS NULL) OR
      ("kind" = 'TASK' AND "taskCommentId" IS NOT NULL AND "generalMessageId" IS NULL AND "announcementId" IS NULL) OR
      ("kind" = 'ANNOUNCEMENT' AND "announcementId" IS NOT NULL AND "generalMessageId" IS NULL AND "taskCommentId" IS NULL)
    )) OR
    ("state" <> 'ATTACHED' AND "expiresAt" IS NOT NULL AND "slot" IS NULL AND "generalMessageId" IS NULL AND "taskCommentId" IS NULL AND "announcementId" IS NULL)
  ),
  CONSTRAINT "DiscussionAttachment_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DiscussionAttachment_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DiscussionAttachment_taskId_organizationId_projectId_fkey" FOREIGN KEY ("taskId", "organizationId", "projectId") REFERENCES "Task"("id", "organizationId", "projectId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DiscussionAttachment_general_scope_fkey" FOREIGN KEY ("generalMessageId", "organizationId", "projectId", "uploaderId") REFERENCES "ProjectGeneralMessage"("id", "organizationId", "projectId", "authorId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DiscussionAttachment_comment_scope_fkey" FOREIGN KEY ("taskCommentId", "organizationId", "taskId", "uploaderId") REFERENCES "TaskComment"("id", "organizationId", "taskId", "authorId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DiscussionAttachment_announcement_scope_fkey" FOREIGN KEY ("announcementId", "organizationId", "projectId", "uploaderId") REFERENCES "ProjectAnnouncement"("id", "organizationId", "projectId", "authorId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DiscussionAttachment_object_key" ON "DiscussionAttachment"("objectKey");
CREATE UNIQUE INDEX "DiscussionAttachment_general_slot_key" ON "DiscussionAttachment"("generalMessageId", "slot");
CREATE UNIQUE INDEX "DiscussionAttachment_comment_slot_key" ON "DiscussionAttachment"("taskCommentId", "slot");
CREATE UNIQUE INDEX "DiscussionAttachment_announcement_slot_key" ON "DiscussionAttachment"("announcementId", "slot");
CREATE INDEX "DiscussionAttachment_project_state_idx" ON "DiscussionAttachment"("organizationId", "projectId", "state");
CREATE INDEX "DiscussionAttachment_uploader_state_idx" ON "DiscussionAttachment"("uploaderId", "state", "expiresAt");
CREATE INDEX "DiscussionAttachment_cleanup_idx" ON "DiscussionAttachment"("state", "expiresAt");
CREATE INDEX "DiscussionAttachment_task_scope_idx" ON "DiscussionAttachment"("taskId", "organizationId", "projectId");
COMMIT;
