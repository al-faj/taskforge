CREATE TYPE "AiQuotaReservationStatus" AS ENUM ('RESERVED', 'SETTLED', 'RELEASED');

ALTER TABLE "AiPlanningJob"
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "instruction" TEXT,
  ADD COLUMN "reservationId" TEXT,
  ADD COLUMN "quotaBucketStart" TIMESTAMP(3),
  ADD COLUMN "reservationStatus" "AiQuotaReservationStatus",
  ADD COLUMN "leaseOwner" TEXT,
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3),
  ADD COLUMN "fencingToken" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "providerAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "providerFinishedAt" TIMESTAMP(3);

UPDATE "AiPlanningJob"
SET
  "requestHash" = COALESCE("contextHash", 'legacy:' || "id"),
  "reservationId" = "id",
  "quotaBucketStart" = date_trunc('day', "createdAt"),
  "reservationStatus" = CASE
    WHEN "status" IN ('PENDING', 'QUEUED', 'RUNNING') THEN 'RESERVED'::"AiQuotaReservationStatus"
    ELSE 'SETTLED'::"AiQuotaReservationStatus"
  END;

ALTER TABLE "AiPlanningJob"
  ALTER COLUMN "requestHash" SET NOT NULL,
  ALTER COLUMN "reservationId" SET NOT NULL,
  ALTER COLUMN "quotaBucketStart" SET NOT NULL,
  ALTER COLUMN "reservationStatus" SET NOT NULL,
  ALTER COLUMN "reservationStatus" SET DEFAULT 'RESERVED';

ALTER TABLE "AiPlanningJob"
  ADD CONSTRAINT "AiPlanningJob_fencingToken_check" CHECK ("fencingToken" >= 0),
  ADD CONSTRAINT "AiPlanningJob_lease_pair_check" CHECK (
    ("leaseOwner" IS NULL AND "leaseExpiresAt" IS NULL)
    OR ("leaseOwner" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)
  );

CREATE UNIQUE INDEX "AiPlanningJob_reservationId_key" ON "AiPlanningJob"("reservationId");
CREATE UNIQUE INDEX "AiPlanningJob_one_active_per_organization_key"
  ON "AiPlanningJob"("organizationId")
  WHERE "status" IN ('PENDING', 'QUEUED', 'RUNNING');
CREATE INDEX "AiPlanningJob_status_leaseExpiresAt_idx" ON "AiPlanningJob"("status", "leaseExpiresAt");
CREATE INDEX "AiPlanningJob_reservationStatus_updatedAt_idx" ON "AiPlanningJob"("reservationStatus", "updatedAt");
