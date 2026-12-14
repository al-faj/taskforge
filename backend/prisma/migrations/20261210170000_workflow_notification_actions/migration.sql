ALTER TYPE "NotificationType"
ADD VALUE 'WORKFLOW_AUTOMATION';

CREATE INDEX "workflow_execution_event_idx"
ON "WorkflowExecution" ("ruleId", "eventKey", "taskId");
