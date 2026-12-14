-- Additive, one-level project conversation threading. Existing messages remain roots.
ALTER TABLE "ProjectGeneralMessage" ADD COLUMN "parentId" TEXT;
ALTER TABLE "ProjectGeneralMessage" ADD CONSTRAINT "ProjectGeneralMessage_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "ProjectGeneralMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "ProjectGeneralMessage_project_thread_idx"
  ON "ProjectGeneralMessage"("organizationId", "projectId", "parentId", "createdAt" DESC, "id" DESC);
