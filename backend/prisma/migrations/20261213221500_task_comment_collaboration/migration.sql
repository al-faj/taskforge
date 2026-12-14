-- Additive TaskForge discussion collaboration schema. Apply only to a verified database.
ALTER TABLE "TaskComment" ADD COLUMN "parentId" TEXT;
ALTER TABLE "TaskComment" ADD COLUMN "mentionedUserIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "TaskComment" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "TaskComment" ADD COLUMN "deletedById" TEXT;
ALTER TABLE "TaskComment" ADD COLUMN "pinnedAt" TIMESTAMP(3);
ALTER TABLE "TaskComment" ADD COLUMN "pinnedById" TEXT;

CREATE INDEX "TaskComment_parentId_idx" ON "TaskComment"("parentId");
CREATE INDEX "TaskComment_taskId_pinnedAt_idx" ON "TaskComment"("taskId", "pinnedAt");
ALTER TABLE "TaskComment" ADD CONSTRAINT "TaskComment_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "TaskComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TaskCommentModerationEvent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" VARCHAR(24) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaskCommentModerationEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TaskCommentModerationEvent_organizationId_taskId_createdAt_idx"
  ON "TaskCommentModerationEvent"("organizationId", "taskId", "createdAt");
ALTER TABLE "TaskCommentModerationEvent" ADD CONSTRAINT "TaskCommentModerationEvent_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "TaskComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TaskCommentReport" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "reporterId" TEXT NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaskCommentReport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaskCommentReport_commentId_reporterId_key" ON "TaskCommentReport"("commentId", "reporterId");
CREATE INDEX "TaskCommentReport_organizationId_taskId_createdAt_idx"
  ON "TaskCommentReport"("organizationId", "taskId", "createdAt");
ALTER TABLE "TaskCommentReport" ADD CONSTRAINT "TaskCommentReport_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "TaskComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
