BEGIN;

CREATE TYPE "GitHubInstallationStatus" AS ENUM ('ACTIVE', 'DISCONNECTED');
CREATE TYPE "GitHubRepositoryStatus" AS ENUM ('ACTIVE', 'REMOVED', 'DISCONNECTED');
CREATE TYPE "GitHubAccountType" AS ENUM ('USER', 'ORGANIZATION');
CREATE TYPE "GitHubRepositorySelection" AS ENUM ('ALL', 'SELECTED');

CREATE TABLE "GitHubConnectionAttempt" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "requestedByUserId" TEXT NOT NULL,
  "stateHash" TEXT NOT NULL,
  "candidateInstallationId" TEXT,
  "authorizationStartedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubConnectionAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GitHubConnectionAttempt_stateHash_format" CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GitHubConnectionAttempt_candidate_id_format" CHECK (
    "candidateInstallationId" IS NULL OR "candidateInstallationId" ~ '^[1-9][0-9]{0,19}$'
  ),
  CONSTRAINT "GitHubConnectionAttempt_expiry" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "GitHubConnectionAttempt_consumed" CHECK (
    "consumedAt" IS NULL OR "consumedAt" >= "createdAt"
  )
);

CREATE TABLE "GitHubInstallation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "githubInstallationId" TEXT NOT NULL,
  "githubAppId" TEXT NOT NULL,
  "githubAccountId" TEXT NOT NULL,
  "accountLogin" TEXT NOT NULL,
  "accountType" "GitHubAccountType" NOT NULL,
  "repositorySelection" "GitHubRepositorySelection" NOT NULL,
  "permissions" JSONB NOT NULL,
  "status" "GitHubInstallationStatus" NOT NULL DEFAULT 'ACTIVE',
  "connectedByUserId" TEXT NOT NULL,
  "lastVerifiedAt" TIMESTAMP(3) NOT NULL,
  "disconnectedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GitHubInstallation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GitHubInstallation_installation_id_format" CHECK ("githubInstallationId" ~ '^[1-9][0-9]{0,19}$'),
  CONSTRAINT "GitHubInstallation_app_id_format" CHECK ("githubAppId" ~ '^[1-9][0-9]{0,19}$'),
  CONSTRAINT "GitHubInstallation_account_id_format" CHECK ("githubAccountId" ~ '^[1-9][0-9]{0,19}$'),
  CONSTRAINT "GitHubInstallation_login_length" CHECK (char_length("accountLogin") BETWEEN 1 AND 100),
  CONSTRAINT "GitHubInstallation_permissions_read_only" CHECK (
    "permissions" = '{"contents":"read","members":"read","metadata":"read","pull_requests":"read"}'::jsonb
  ),
  CONSTRAINT "GitHubInstallation_disconnect_state" CHECK (
    ("status" = 'ACTIVE' AND "disconnectedAt" IS NULL)
    OR ("status" = 'DISCONNECTED' AND "disconnectedAt" IS NOT NULL)
  )
);

CREATE TABLE "GitHubRepository" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "githubRepositoryId" TEXT NOT NULL,
  "ownerLogin" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "defaultBranch" TEXT,
  "isPrivate" BOOLEAN NOT NULL,
  "isArchived" BOOLEAN NOT NULL DEFAULT false,
  "status" "GitHubRepositoryStatus" NOT NULL DEFAULT 'ACTIVE',
  "removedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GitHubRepository_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GitHubRepository_repository_id_format" CHECK ("githubRepositoryId" ~ '^[1-9][0-9]{0,19}$'),
  CONSTRAINT "GitHubRepository_owner_length" CHECK (char_length("ownerLogin") BETWEEN 1 AND 100),
  CONSTRAINT "GitHubRepository_name_length" CHECK (char_length("name") BETWEEN 1 AND 100),
  CONSTRAINT "GitHubRepository_branch_length" CHECK ("defaultBranch" IS NULL OR char_length("defaultBranch") BETWEEN 1 AND 255),
  CONSTRAINT "GitHubRepository_removed_state" CHECK (
    ("status" = 'ACTIVE' AND "removedAt" IS NULL)
    OR ("status" <> 'ACTIVE' AND "removedAt" IS NOT NULL)
  )
);

CREATE TABLE "GitHubProjectRepository" (
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "connectedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubProjectRepository_pkey" PRIMARY KEY ("organizationId", "projectId", "repositoryId")
);

CREATE UNIQUE INDEX "GitHubConnectionAttempt_stateHash_key" ON "GitHubConnectionAttempt"("stateHash");
CREATE INDEX "GitHubConnectionAttempt_actor_expiry_idx" ON "GitHubConnectionAttempt"("organizationId", "requestedByUserId", "expiresAt");
CREATE INDEX "GitHubConnectionAttempt_expiresAt_consumedAt_idx" ON "GitHubConnectionAttempt"("expiresAt", "consumedAt");

CREATE UNIQUE INDEX "GitHubInstallation_githubInstallationId_key" ON "GitHubInstallation"("githubInstallationId");
CREATE UNIQUE INDEX "GitHubInstallation_id_organizationId_key" ON "GitHubInstallation"("id", "organizationId");
CREATE INDEX "GitHubInstallation_organizationId_status_createdAt_idx" ON "GitHubInstallation"("organizationId", "status", "createdAt");
CREATE INDEX "GitHubInstallation_githubAccountId_status_idx" ON "GitHubInstallation"("githubAccountId", "status");

CREATE UNIQUE INDEX "GitHubRepository_githubRepositoryId_key" ON "GitHubRepository"("githubRepositoryId");
CREATE UNIQUE INDEX "GitHubRepository_id_organizationId_key" ON "GitHubRepository"("id", "organizationId");
CREATE INDEX "GitHubRepository_organizationId_installationId_status_idx" ON "GitHubRepository"("organizationId", "installationId", "status");
CREATE INDEX "GitHubRepository_organizationId_ownerLogin_name_idx" ON "GitHubRepository"("organizationId", "ownerLogin", "name");

CREATE INDEX "GitHubProjectRepository_organizationId_repositoryId_idx" ON "GitHubProjectRepository"("organizationId", "repositoryId");
CREATE INDEX "GitHubProjectRepository_organizationId_projectId_createdAt_idx" ON "GitHubProjectRepository"("organizationId", "projectId", "createdAt");

ALTER TABLE "GitHubConnectionAttempt" ADD CONSTRAINT "GitHubConnectionAttempt_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GitHubConnectionAttempt" ADD CONSTRAINT "GitHubConnectionAttempt_requestedByUserId_organizationId_fkey"
  FOREIGN KEY ("requestedByUserId", "organizationId") REFERENCES "OrganizationMember"("userId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GitHubInstallation" ADD CONSTRAINT "GitHubInstallation_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "GitHubRepository" ADD CONSTRAINT "GitHubRepository_installationId_organizationId_fkey"
  FOREIGN KEY ("installationId", "organizationId") REFERENCES "GitHubInstallation"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GitHubProjectRepository" ADD CONSTRAINT "GitHubProjectRepository_projectId_organizationId_fkey"
  FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GitHubProjectRepository" ADD CONSTRAINT "GitHubProjectRepository_repositoryId_organizationId_fkey"
  FOREIGN KEY ("repositoryId", "organizationId") REFERENCES "GitHubRepository"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;


CREATE FUNCTION "guard_github_installation_claim"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'GitHub installation ownership claims are permanent' USING ERRCODE = '23514';
  END IF;
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
     OR NEW."githubInstallationId" IS DISTINCT FROM OLD."githubInstallationId" THEN
    RAISE EXCEPTION 'GitHub installation claim identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "GitHubInstallation_guard_claim"
BEFORE UPDATE OR DELETE ON "GitHubInstallation"
FOR EACH ROW EXECUTE FUNCTION "guard_github_installation_claim"();

CREATE FUNCTION "guard_github_repository_claim"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'GitHub repository ownership claims are permanent' USING ERRCODE = '23514';
  END IF;
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
     OR NEW."githubRepositoryId" IS DISTINCT FROM OLD."githubRepositoryId" THEN
    RAISE EXCEPTION 'GitHub repository claim identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "GitHubRepository_guard_claim"
BEFORE UPDATE OR DELETE ON "GitHubRepository"
FOR EACH ROW EXECUTE FUNCTION "guard_github_repository_claim"();


CREATE FUNCTION "guard_github_actor_membership"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "OrganizationMember"
  WHERE "userId" = NEW."connectedByUserId"
    AND "organizationId" = NEW."organizationId"
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid GitHub actor membership'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "GitHubInstallation_guard_actor"
BEFORE INSERT OR UPDATE OF "connectedByUserId", "organizationId"
ON "GitHubInstallation"
FOR EACH ROW EXECUTE FUNCTION "guard_github_actor_membership"();

CREATE TRIGGER "GitHubProjectRepository_guard_actor"
BEFORE INSERT OR UPDATE OF "connectedByUserId", "organizationId"
ON "GitHubProjectRepository"
FOR EACH ROW EXECUTE FUNCTION "guard_github_actor_membership"();

COMMIT;
