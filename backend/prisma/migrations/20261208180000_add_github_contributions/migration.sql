-- CreateEnum
CREATE TYPE "GitHubContributionKind" AS ENUM ('COMMIT', 'PULL_REQUEST');

-- CreateEnum
CREATE TYPE "GitHubContributionState" AS ENUM ('COMMITTED', 'OPEN', 'DRAFT', 'CLOSED', 'MERGED');

-- CreateTable
CREATE TABLE "GitHubContribution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "kind" "GitHubContributionKind" NOT NULL,
    "externalKey" TEXT NOT NULL,
    "state" "GitHubContributionState" NOT NULL,
    "providerUpdatedAt" TIMESTAMP(3) NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHubContribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitHubTaskContribution" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "contributionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitHubTaskContribution_pkey" PRIMARY KEY ("taskId","contributionId")
);

-- CreateIndex
CREATE INDEX "GitHubContribution_organizationId_repositoryId_kind_provide_idx" ON "GitHubContribution"("organizationId", "repositoryId", "kind", "providerUpdatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubContribution_repositoryId_kind_externalKey_key" ON "GitHubContribution"("repositoryId", "kind", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubContribution_id_organizationId_repositoryId_key" ON "GitHubContribution"("id", "organizationId", "repositoryId");

-- CreateIndex
CREATE INDEX "GitHubTaskContribution_organizationId_projectId_taskId_idx" ON "GitHubTaskContribution"("organizationId", "projectId", "taskId");

-- CreateIndex
CREATE INDEX "GitHubTaskContribution_organizationId_projectId_repositoryI_idx" ON "GitHubTaskContribution"("organizationId", "projectId", "repositoryId");

-- CreateIndex
CREATE INDEX "GitHubTaskContribution_contributionId_organizationId_reposi_idx" ON "GitHubTaskContribution"("contributionId", "organizationId", "repositoryId");

-- AddForeignKey
ALTER TABLE "GitHubContribution" ADD CONSTRAINT "GitHubContribution_repositoryId_organizationId_fkey" FOREIGN KEY ("repositoryId", "organizationId") REFERENCES "GitHubRepository"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubTaskContribution" ADD CONSTRAINT "GitHubTaskContribution_taskId_organizationId_projectId_fkey" FOREIGN KEY ("taskId", "organizationId", "projectId") REFERENCES "Task"("id", "organizationId", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubTaskContribution" ADD CONSTRAINT "GitHubTaskContribution_contributionId_organizationId_repos_fkey" FOREIGN KEY ("contributionId", "organizationId", "repositoryId") REFERENCES "GitHubContribution"("id", "organizationId", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubTaskContribution" ADD CONSTRAINT "GitHubTaskContribution_organizationId_projectId_repository_fkey" FOREIGN KEY ("organizationId", "projectId", "repositoryId") REFERENCES "GitHubProjectRepository"("organizationId", "projectId", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "GitHubContribution"
ADD CONSTRAINT "github_contribution_valid_kind"
CHECK (
  (
    "kind" = 'COMMIT'
    AND "state" = 'COMMITTED'
    AND "externalKey" ~ '^[0-9a-f]{40}$'
  )
  OR
  (
    "kind" = 'PULL_REQUEST'
    AND "state" IN ('OPEN', 'DRAFT', 'CLOSED', 'MERGED')
    AND "externalKey" ~ '^[1-9][0-9]{0,15}$'
  )
);
