BEGIN;

CREATE TYPE "WorkflowExecutionOutcome" AS ENUM (
    'NOTIFIED',
    'REUSED_NOTIFICATION',
    'SKIPPED'
);

CREATE TABLE "WorkflowExecution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleRevision" TEXT NOT NULL,
    "trigger" "WorkflowTrigger" NOT NULL,
    "eventKey" VARCHAR(160) NOT NULL,
    "dedupeKey" CHAR(64) NOT NULL,
    "recipientId" TEXT,
    "outcome" "WorkflowExecutionOutcome" NOT NULL,
    "reason" VARCHAR(80),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowExecution_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "workflow_execution_task_fkey"
        FOREIGN KEY (
            "taskId", "organizationId", "projectId"
        )
        REFERENCES "Task" (
            "id", "organizationId", "projectId"
        )
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "workflow_execution_dedupe_check"
        CHECK ("dedupeKey" ~ '^[a-f0-9]{64}$'),

    CONSTRAINT "workflow_execution_recipient_check"
        CHECK (
            "outcome" = 'SKIPPED'
            OR "recipientId" IS NOT NULL
        )
);

CREATE UNIQUE INDEX "workflow_execution_dedupe_key"
ON "WorkflowExecution" ("dedupeKey");

CREATE INDEX "workflow_execution_history_idx"
ON "WorkflowExecution" (
    "organizationId", "projectId", "createdAt", "id"
);

COMMIT;
