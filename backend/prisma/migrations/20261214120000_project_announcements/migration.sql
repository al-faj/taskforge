-- Feature 1.6: project-scoped announcements and typed notifications.
-- Additive only: existing project, discussion, and notification rows are preserved.
CREATE TYPE "AnnouncementPriority" AS ENUM ('NORMAL', 'IMPORTANT', 'CRITICAL');

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROJECT_ANNOUNCEMENT';

CREATE TABLE "ProjectAnnouncement" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "body" VARCHAR(3000) NOT NULL,
  "priority" "AnnouncementPriority" NOT NULL DEFAULT 'NORMAL',
  "pinned" BOOLEAN NOT NULL DEFAULT false,
  "editedById" TEXT,
  "pinnedById" TEXT,
  "deletedAt" TIMESTAMP(3),
  "deletedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectAnnouncement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProjectAnnouncement_title_length_chk" CHECK (char_length("title") BETWEEN 1 AND 120),
  CONSTRAINT "ProjectAnnouncement_body_length_chk" CHECK (char_length("body") BETWEEN 1 AND 3000)
);

CREATE INDEX "ProjectAnnouncement_scope_order_idx"
  ON "ProjectAnnouncement"("organizationId", "projectId", "deletedAt", "pinned" DESC, "createdAt" DESC, "id" DESC);
CREATE INDEX "ProjectAnnouncement_author_idx"
  ON "ProjectAnnouncement"("authorId", "createdAt" DESC);

ALTER TABLE "ProjectAnnouncement" ADD CONSTRAINT "ProjectAnnouncement_project_fkey"
  FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectAnnouncement" ADD CONSTRAINT "ProjectAnnouncement_organization_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectAnnouncement" ADD CONSTRAINT "ProjectAnnouncement_author_fkey"
  FOREIGN KEY ("authorId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Notification" ADD COLUMN "announcementId" TEXT;
CREATE INDEX "Notification_announcementId_idx" ON "Notification"("announcementId");
CREATE UNIQUE INDEX "Notification_announcement_recipient_key"
  ON "Notification"("announcementId", "recipientId");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_announcementId_fkey"
  FOREIGN KEY ("announcementId") REFERENCES "ProjectAnnouncement"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Extend the existing exclusive notification context invariant with announcements.
ALTER TABLE "Notification" DROP CONSTRAINT "Notification_context_chk";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_context_chk" CHECK (
  ("taskId" IS NOT NULL AND "projectId" IS NULL AND "generalMessageId" IS NULL AND "announcementId" IS NULL)
  OR ("taskId" IS NULL AND "projectId" IS NOT NULL AND "generalMessageId" IS NOT NULL AND "announcementId" IS NULL)
  OR ("taskId" IS NULL AND "projectId" IS NOT NULL AND "generalMessageId" IS NULL AND "announcementId" IS NOT NULL)
);
