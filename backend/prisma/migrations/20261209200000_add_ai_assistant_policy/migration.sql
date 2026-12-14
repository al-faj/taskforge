CREATE TABLE "AiAssistantProjectPolicy" (
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "revision" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    PRIMARY KEY ("projectId", "organizationId"),

    CONSTRAINT "rag_project_policy_fkey"
        FOREIGN KEY ("projectId", "organizationId")
        REFERENCES "Project" ("id", "organizationId")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AiAssistantProviderQuota" (
    "scope" VARCHAR(100) NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY ("scope", "bucketStart"),

    CONSTRAINT "rag_quota_nonnegative"
        CHECK ("used" >= 0)
);

CREATE INDEX "rag_quota_bucket_idx"
ON "AiAssistantProviderQuota" ("bucketStart");
