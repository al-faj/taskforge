CREATE TYPE "SprintStatus" AS ENUM (
    'PLANNED',
    'ACTIVE',
    'COMPLETED'
);

CREATE TABLE "Sprint" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "goal" VARCHAR(2000),
    "status" "SprintStatus" NOT NULL DEFAULT 'PLANNED',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "baselineTaskCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sprint_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "Sprint_valid_date_range"
        CHECK ("startDate" < "endDate"),

    CONSTRAINT "Sprint_nonempty_name"
        CHECK (char_length(btrim("name")) > 0),

    CONSTRAINT "Sprint_valid_lifecycle"
        CHECK (
            (
                "status" = 'PLANNED'
                AND "startedAt" IS NULL
                AND "completedAt" IS NULL
                AND "baselineTaskCount" IS NULL
            )
            OR
            (
                "status" = 'ACTIVE'
                AND "startedAt" IS NOT NULL
                AND "completedAt" IS NULL
                AND "baselineTaskCount" IS NOT NULL
                AND "baselineTaskCount" >= 0
            )
            OR
            (
                "status" = 'COMPLETED'
                AND "startedAt" IS NOT NULL
                AND "completedAt" IS NOT NULL
                AND "completedAt" >= "startedAt"
                AND "baselineTaskCount" IS NOT NULL
                AND "baselineTaskCount" >= 0
            )
        )
);

CREATE TABLE "SprintTask" (
    "id" TEXT NOT NULL,
    "sprintId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "statusAtClose" "TaskStatus",
    "titleAtClose" TEXT,

    CONSTRAINT "SprintTask_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "SprintTask_valid_release"
        CHECK (
            "releasedAt" IS NULL
            OR "releasedAt" >= "assignedAt"
        ),

    CONSTRAINT "SprintTask_valid_snapshot"
        CHECK (
            (
                "statusAtClose" IS NULL
                AND "titleAtClose" IS NULL
            )
            OR
            (
                "releasedAt" IS NOT NULL
                AND "statusAtClose" IS NOT NULL
                AND "titleAtClose" IS NOT NULL
            )
        )
);

CREATE UNIQUE INDEX "Sprint_id_organizationId_projectId_key"
ON "Sprint" ("id", "organizationId", "projectId");

CREATE INDEX "Sprint_organizationId_projectId_status_idx"
ON "Sprint" ("organizationId", "projectId", "status");

CREATE INDEX "Sprint_createdById_idx"
ON "Sprint" ("createdById");

CREATE INDEX "SprintTask_sprintId_releasedAt_idx"
ON "SprintTask" ("sprintId", "releasedAt");

CREATE INDEX "SprintTask_organizationId_projectId_taskId_idx"
ON "SprintTask" ("organizationId", "projectId", "taskId");

CREATE INDEX "SprintTask_taskId_idx"
ON "SprintTask" ("taskId");

-- Enforce one active sprint per project, even during concurrent requests.
CREATE UNIQUE INDEX "Sprint_one_active_per_project"
ON "Sprint" ("organizationId", "projectId")
WHERE "status" = 'ACTIVE';

-- Enforce one current sprint assignment per task.
CREATE UNIQUE INDEX "SprintTask_one_current_assignment"
ON "SprintTask" ("taskId")
WHERE "releasedAt" IS NULL;

ALTER TABLE "Sprint"
ADD CONSTRAINT "Sprint_projectId_organizationId_fkey"
FOREIGN KEY ("projectId", "organizationId")
REFERENCES "Project" ("id", "organizationId")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Sprint"
ADD CONSTRAINT "Sprint_createdById_fkey"
FOREIGN KEY ("createdById")
REFERENCES "User" ("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SprintTask"
ADD CONSTRAINT "SprintTask_sprintId_organizationId_projectId_fkey"
FOREIGN KEY ("sprintId", "organizationId", "projectId")
REFERENCES "Sprint" ("id", "organizationId", "projectId")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SprintTask"
ADD CONSTRAINT "SprintTask_taskId_organizationId_projectId_fkey"
FOREIGN KEY ("taskId", "organizationId", "projectId")
REFERENCES "Task" ("id", "organizationId", "projectId")
ON DELETE RESTRICT ON UPDATE CASCADE;
