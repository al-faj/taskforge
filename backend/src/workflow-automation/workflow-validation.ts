import { BadRequestException } from '@nestjs/common';

import {
  WorkflowTrigger,
  WorkflowAction,
} from '@prisma/client';

const allowed = new Map<WorkflowTrigger, WorkflowAction>([
  [
    WorkflowTrigger.HIGH_PRIORITY_TASK_CREATED,
    WorkflowAction.NOTIFY_PROJECT_MANAGERS,
  ],
  [
    WorkflowTrigger.TASK_ENTERED_REVIEW,
    WorkflowAction.NOTIFY_PROJECT_MANAGERS,
  ],
  [
    WorkflowTrigger.TASK_ASSIGNED,
    WorkflowAction.NOTIFY_ASSIGNEE,
  ],
  [
    WorkflowTrigger.TASK_OVERDUE,
    WorkflowAction.NOTIFY_PROJECT_MANAGERS,
  ],
  [
    WorkflowTrigger.DEPENDENCY_UNBLOCKED,
    WorkflowAction.NOTIFY_UNBLOCKED_ASSIGNEE,
  ],
]);

export function validateWorkflowRule(
  trigger: unknown,
  action: unknown,
): {
  trigger: WorkflowTrigger;
  action: WorkflowAction;
} {
  if (
    typeof trigger !== 'string' ||
    typeof action !== 'string' ||
    !allowed.has(trigger as WorkflowTrigger) ||
    allowed.get(trigger as WorkflowTrigger) !== action
  ) {
    throw new BadRequestException(
      'Invalid workflow trigger or action',
    );
  }

  return {
    trigger: trigger as WorkflowTrigger,
    action: action as WorkflowAction,
  };
}
