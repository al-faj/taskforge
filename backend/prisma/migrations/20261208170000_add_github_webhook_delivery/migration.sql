BEGIN;

CREATE TYPE "GitHubWebhookStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'PROCESSED',
  'DEAD_LETTER'
);

CREATE TABLE "GitHubWebhookDelivery" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "githubDeliveryId" TEXT NOT NULL,
  "eventName" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "encryptedPayload" BYTEA,
  "encryptionKeyId" TEXT,
  "status" "GitHubWebhookStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "processingToken" TEXT,
  "lastErrorCode" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "terminalAt" TIMESTAMP(3),
  "payloadPurgedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GitHubWebhookDelivery_pkey"
    PRIMARY KEY ("id"),

  CONSTRAINT "github_delivery_id_format" CHECK (
    "githubDeliveryId" ~
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),

  CONSTRAINT "github_delivery_digest_format" CHECK (
    "payloadDigest" ~ '^[0-9a-f]{64}$'
  ),

  CONSTRAINT "github_delivery_event_scope" CHECK (
    "eventName" IN (
      'push',
      'pull_request',
      'installation',
      'installation_repositories'
    )
  ),

  CONSTRAINT "github_delivery_attempts_valid" CHECK (
    "attempts" >= 0
  ),

  CONSTRAINT "github_delivery_lease_valid" CHECK (
    (
      "status" = 'PROCESSING'
      AND "lockedAt" IS NOT NULL
      AND "processingToken" IS NOT NULL
    )
    OR
    (
      "status" <> 'PROCESSING'
      AND "lockedAt" IS NULL
      AND "processingToken" IS NULL
    )
  ),

  CONSTRAINT "github_delivery_terminal_valid" CHECK (
    (
      "status" IN ('PROCESSED', 'DEAD_LETTER')
      AND "terminalAt" IS NOT NULL
    )
    OR
    (
      "status" IN ('PENDING', 'PROCESSING')
      AND "terminalAt" IS NULL
    )
  ),

  CONSTRAINT "github_delivery_payload_valid" CHECK (
    (
      "encryptedPayload" IS NOT NULL
      AND octet_length("encryptedPayload") BETWEEN 1 AND 1572864
      AND "encryptionKeyId" IS NOT NULL
      AND "encryptionKeyId" ~ '^[A-Za-z0-9_-]{1,64}$'
      AND "payloadPurgedAt" IS NULL
    )
    OR
    (
      "encryptedPayload" IS NULL
      AND "encryptionKeyId" IS NULL
      AND "payloadPurgedAt" IS NOT NULL
      AND "status" IN ('PROCESSED', 'DEAD_LETTER')
    )
  ),

  CONSTRAINT "github_delivery_error_code_valid" CHECK (
    "lastErrorCode" IS NULL
    OR "lastErrorCode" ~ '^[A-Z0-9_]{1,64}$'
  ),

  CONSTRAINT "github_delivery_installation_tenant_fkey"
    FOREIGN KEY ("installationId", "organizationId")
    REFERENCES "GitHubInstallation"("id", "organizationId")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GitHubWebhookDelivery_githubDeliveryId_key"
  ON "GitHubWebhookDelivery"("githubDeliveryId");

CREATE UNIQUE INDEX "github_delivery_tenant_key"
  ON "GitHubWebhookDelivery"("id", "organizationId");

CREATE UNIQUE INDEX "github_delivery_digest_key"
  ON "GitHubWebhookDelivery"(
    "installationId", "organizationId", "payloadDigest"
  );

CREATE INDEX "github_delivery_retry_idx"
  ON "GitHubWebhookDelivery"("status", "nextAttemptAt");

CREATE INDEX "github_delivery_lease_idx"
  ON "GitHubWebhookDelivery"("status", "lockedAt");

CREATE INDEX "github_delivery_retention_idx"
  ON "GitHubWebhookDelivery"("status", "terminalAt");

CREATE INDEX "github_delivery_tenant_received_idx"
  ON "GitHubWebhookDelivery"("organizationId", "receivedAt");

COMMIT;
