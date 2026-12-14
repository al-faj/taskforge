-- Additive pins for project-wide General messages; no existing rows deleted.
ALTER TABLE "ProjectGeneralMessage" ADD COLUMN "pinnedAt" TIMESTAMP(3), ADD COLUMN "pinnedById" TEXT;
CREATE INDEX "ProjectGeneralMessage_project_pinned_idx" ON "ProjectGeneralMessage"("organizationId", "projectId", "pinnedAt" DESC);
