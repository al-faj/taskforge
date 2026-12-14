-- Project-scoped General discussion messages. Additive migration, no existing data touched.
CREATE TABLE "ProjectGeneralMessage" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "content" VARCHAR(5000) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "deletedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectGeneralMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProjectGeneralMessage_org_project_date_idx"
  ON "ProjectGeneralMessage" ("organizationId", "projectId", "createdAt" DESC, "id" DESC);
CREATE INDEX "ProjectGeneralMessage_author_date_idx"
  ON "ProjectGeneralMessage" ("authorId", "createdAt");
ALTER TABLE "ProjectGeneralMessage" ADD CONSTRAINT "ProjectGeneralMessage_project_fkey"
  FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectGeneralMessage" ADD CONSTRAINT "ProjectGeneralMessage_author_fkey"
  FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
