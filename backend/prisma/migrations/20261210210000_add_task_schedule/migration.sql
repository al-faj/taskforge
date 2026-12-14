ALTER TABLE "Task"
ADD COLUMN "startDate" TIMESTAMP(3);

ALTER TABLE "Task"
ADD CONSTRAINT "Task_valid_schedule"
CHECK (
  "startDate" IS NULL
  OR "dueDate" IS NULL
  OR "startDate" <= "dueDate"
);
