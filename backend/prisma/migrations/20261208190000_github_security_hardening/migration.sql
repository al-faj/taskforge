BEGIN;

ALTER TABLE "GitHubInstallation"
  ADD COLUMN "connectionGeneration" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "reconciliationToken" TEXT,
  ADD COLUMN "reconciliationLockedAt" TIMESTAMP(3);

ALTER TABLE "GitHubInstallation"
  ADD CONSTRAINT "github_installation_generation_valid"
    CHECK ("connectionGeneration" > 0),
  ADD CONSTRAINT "github_installation_reconciliation_lease_valid"
    CHECK (
      ("reconciliationToken" IS NULL AND "reconciliationLockedAt" IS NULL)
      OR
      (
        "reconciliationToken" IS NOT NULL
        AND "reconciliationLockedAt" IS NOT NULL
        AND "reconciliationToken" ~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
    );

CREATE INDEX "github_installation_reconciliation_lease_idx"
  ON "GitHubInstallation"("status", "reconciliationLockedAt");

ALTER TABLE "GitHubWebhookDelivery"
  ADD COLUMN "connectionGeneration" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "github_delivery_generation_valid"
    CHECK ("connectionGeneration" > 0);

COMMIT;
