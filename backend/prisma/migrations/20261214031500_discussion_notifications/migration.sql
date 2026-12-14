-- Discussion notifications (additive). Existing task notifications remain linked to Task.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROJECT_GENERAL_MENTION';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROJECT_GENERAL_REPLY';

ALTER TABLE "Notification" ALTER COLUMN "taskId" DROP NOT NULL;
ALTER TABLE "Notification" ADD COLUMN "projectId" TEXT;
ALTER TABLE "Notification" ADD COLUMN "generalMessageId" TEXT;

CREATE INDEX "Notification_general_scope_idx"
  ON "Notification"("organizationId", "projectId", "recipientId", "createdAt");
CREATE INDEX "Notification_generalMessageId_idx" ON "Notification"("generalMessageId");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_projectId_organizationId_fkey"
  FOREIGN KEY ("projectId", "organizationId")
  REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_generalMessageId_fkey"
  FOREIGN KEY ("generalMessageId") REFERENCES "ProjectGeneralMessage"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_context_chk" CHECK (
  ("taskId" IS NOT NULL AND "projectId" IS NULL AND "generalMessageId" IS NULL)
  OR ("taskId" IS NULL AND "projectId" IS NOT NULL AND "generalMessageId" IS NOT NULL)
);
