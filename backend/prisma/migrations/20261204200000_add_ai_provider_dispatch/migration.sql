-- Durable dispatch authorization; intentionally independent of cascading job deletion.
CREATE TABLE "AiProviderDispatch" (
    "jobId" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMPTZ(3) NOT NULL,
    "bucketStart" TIMESTAMPTZ(3) NOT NULL,
    "inputTokenBudget" INTEGER NOT NULL CHECK ("inputTokenBudget" > 0 AND "inputTokenBudget" <= 16000),
    CONSTRAINT "AiProviderDispatch_pkey" PRIMARY KEY ("jobId")
);
CREATE INDEX "AiProviderDispatch_dispatchedAt_idx" ON "AiProviderDispatch"("dispatchedAt");
CREATE INDEX "AiProviderDispatch_bucketStart_idx" ON "AiProviderDispatch"("bucketStart");
