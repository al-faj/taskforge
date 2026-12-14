BEGIN;

CREATE TYPE "WorkflowTrigger" AS ENUM (
    'HIGH_PRIORITY_TASK_CREATED',
    'TASK_ENTERED_REVIEW',
    'TASK_ASSIGNED',
    'TASK_OVERDUE',
    'DEPENDENCY_UNBLOCKED'
);

CREATE TYPE "WorkflowAction" AS ENUM (
    'NOTIFY_PROJECT_MANAGERS',
    'NOTIFY_ASSIGNEE',
    'NOTIFY_UNBLOCKED_ASSIGNEE'
);

CREATE TABLE "WorkflowRule" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "trigger" "WorkflowTrigger" NOT NULL,
    "action" "WorkflowAction" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "revision" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowRule_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "workflow_rule_project_fkey"
        FOREIGN KEY ("projectId", "organizationId")
        REFERENCES "Project" ("id", "organizationId")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "workflow_rule_trigger_action_check"
        CHECK (
            (
                "trigger" IN (
                    'HIGH_PRIORITY_TASK_CREATED',
                    'TASK_ENTERED_REVIEW',
                    'TASK_OVERDUE'
                )
                AND "action" = 'NOTIFY_PROJECT_MANAGERS'
            )
            OR (
                "trigger" = 'TASK_ASSIGNED'
                AND "action" = 'NOTIFY_ASSIGNEE'
            )
            OR (
                "trigger" = 'DEPENDENCY_UNBLOCKED'
                AND "action" = 'NOTIFY_UNBLOCKED_ASSIGNEE'
            )
        )
);

CREATE UNIQUE INDEX "workflow_rule_project_trigger_key"
ON "WorkflowRule" (
    "projectId", "organizationId", "trigger"
);

CREATE INDEX "workflow_rule_enabled_trigger_idx"
ON "WorkflowRule" (
    "organizationId", "projectId", "enabled", "trigger"
);

COMMIT;
