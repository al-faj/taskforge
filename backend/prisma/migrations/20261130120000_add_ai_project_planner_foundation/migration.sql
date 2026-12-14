CREATE TYPE "AiPlanningDraftStatus" AS ENUM ('DRAFT', 'APPROVED');
CREATE TYPE "AiPlanningVersionSource" AS ENUM ('CREATED', 'MANUAL', 'AI_GENERATED', 'AI_REFINED');
CREATE TYPE "AiPlanningJobAction" AS ENUM ('GENERATE', 'ADD', 'IMPROVE', 'REGENERATE');
CREATE TYPE "AiPlanningJobStatus" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'STALE');
CREATE TYPE "AiUsageScope" AS ENUM ('USER', 'ORGANIZATION', 'GLOBAL');

CREATE TABLE "AiPlanningDraft" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "approvedById" TEXT,
    "status" "AiPlanningDraftStatus" NOT NULL DEFAULT 'DRAFT',
    "requirements" TEXT NOT NULL,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "approvalIdempotencyKey" TEXT,
    "approvedTaskIds" JSONB,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiPlanningDraft_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AiPlanningDraft_currentVersion_check" CHECK ("currentVersion" > 0)
);

CREATE TABLE "AiPlanningDraftVersion" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "source" "AiPlanningVersionSource" NOT NULL,
    "document" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiPlanningDraftVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AiPlanningDraftVersion_version_check" CHECK ("version" > 0)
);

CREATE TABLE "AiPlanningJob" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "action" "AiPlanningJobAction" NOT NULL,
    "status" "AiPlanningJobStatus" NOT NULL DEFAULT 'PENDING',
    "baseVersion" INTEGER NOT NULL,
    "resultVersion" INTEGER,
    "idempotencyKey" TEXT NOT NULL,
    "contextHash" TEXT,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "errorCode" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiPlanningJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AiPlanningJob_versions_check" CHECK ("baseVersion" > 0 AND "schemaVersion" > 0 AND ("resultVersion" IS NULL OR "resultVersion" > 0)),
    CONSTRAINT "AiPlanningJob_tokens_check" CHECK (("inputTokens" IS NULL OR "inputTokens" >= 0) AND ("outputTokens" IS NULL OR "outputTokens" >= 0))
);

CREATE TABLE "AiUsageBucket" (
    "scope" "AiUsageScope" NOT NULL,
    "scopeId" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "usedRequests" INTEGER NOT NULL DEFAULT 0,
    "reservedRequests" INTEGER NOT NULL DEFAULT 0,
    "inFlight" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiUsageBucket_pkey" PRIMARY KEY ("scope", "scopeId", "bucketStart"),
    CONSTRAINT "AiUsageBucket_nonnegative_check" CHECK (
        "usedRequests" >= 0 AND "reservedRequests" >= 0 AND "inFlight" >= 0
        AND "inputTokens" >= 0 AND "outputTokens" >= 0
    )
);

CREATE UNIQUE INDEX "AiPlanningDraft_id_organizationId_key" ON "AiPlanningDraft"("id", "organizationId");
CREATE UNIQUE INDEX "AiPlanningDraft_id_organizationId_projectId_key" ON "AiPlanningDraft"("id", "organizationId", "projectId");
CREATE UNIQUE INDEX "AiPlanningDraft_organizationId_approvalIdempotencyKey_key" ON "AiPlanningDraft"("organizationId", "approvalIdempotencyKey");
CREATE INDEX "AiPlanningDraft_organizationId_projectId_updatedAt_idx" ON "AiPlanningDraft"("organizationId", "projectId", "updatedAt" DESC);
CREATE INDEX "AiPlanningDraft_createdById_idx" ON "AiPlanningDraft"("createdById");
CREATE INDEX "AiPlanningDraft_approvedById_idx" ON "AiPlanningDraft"("approvedById");

CREATE UNIQUE INDEX "AiPlanningDraftVersion_draftId_version_key" ON "AiPlanningDraftVersion"("draftId", "version");
CREATE INDEX "AiPlanningDraftVersion_organizationId_draftId_createdAt_idx" ON "AiPlanningDraftVersion"("organizationId", "draftId", "createdAt" DESC);
CREATE INDEX "AiPlanningDraftVersion_createdById_idx" ON "AiPlanningDraftVersion"("createdById");

CREATE UNIQUE INDEX "AiPlanningJob_organizationId_idempotencyKey_key" ON "AiPlanningJob"("organizationId", "idempotencyKey");
CREATE INDEX "AiPlanningJob_organizationId_status_createdAt_idx" ON "AiPlanningJob"("organizationId", "status", "createdAt");
CREATE INDEX "AiPlanningJob_draftId_createdAt_idx" ON "AiPlanningJob"("draftId", "createdAt" DESC);
CREATE INDEX "AiPlanningJob_requestedById_idx" ON "AiPlanningJob"("requestedById");
CREATE INDEX "AiUsageBucket_bucketStart_scope_idx" ON "AiUsageBucket"("bucketStart", "scope");

ALTER TABLE "AiPlanningDraft" ADD CONSTRAINT "AiPlanningDraft_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiPlanningDraft" ADD CONSTRAINT "AiPlanningDraft_projectId_organizationId_fkey"
    FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiPlanningDraftVersion" ADD CONSTRAINT "AiPlanningDraftVersion_draftId_organizationId_fkey"
    FOREIGN KEY ("draftId", "organizationId") REFERENCES "AiPlanningDraft"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AiPlanningJob" ADD CONSTRAINT "AiPlanningJob_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiPlanningJob" ADD CONSTRAINT "AiPlanningJob_projectId_organizationId_fkey"
    FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiPlanningJob" ADD CONSTRAINT "AiPlanningJob_draftId_organizationId_projectId_fkey"
    FOREIGN KEY ("draftId", "organizationId", "projectId") REFERENCES "AiPlanningDraft"("id", "organizationId", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
