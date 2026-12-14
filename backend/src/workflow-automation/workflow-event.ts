import { createHash } from 'node:crypto';

import {
  TaskPriority,
  TaskStatus,
  WorkflowTrigger,
} from '@prisma/client';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type EventType =
  | 'TASK_CREATED'
  | 'TASK_ASSIGNED'
  | 'TASK_STATUS_CHANGED';

export type WorkflowEventSnapshot = {
  version: 1;
  projectId: string;
  priority: TaskPriority | null;
  assigneeId: string | null;
  previousStatus: TaskStatus | null;
  newStatus: TaskStatus | null;
  alreadyNotified: string[];
};

export interface WorkflowTaskEvent {
  eventId: string;
  organizationId: string;
  taskId: string;
  actorId: string;
  eventType: EventType;
  occurredAt: string;
  workflow: WorkflowEventSnapshot;
}

function record(value: unknown):
  Record<string, unknown> | null {
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function status(value: unknown): value is TaskStatus {
  return Object.values(TaskStatus)
    .includes(value as TaskStatus);
}

function priority(value: unknown): value is TaskPriority {
  return Object.values(TaskPriority)
    .includes(value as TaskPriority);
}

export function parseWorkflowEvent(
  value: unknown,
): WorkflowTaskEvent | null {
  const event = record(value);

  if (!event) return null;

  const snapshot = record(event.workflow);

  if (
    !snapshot ||
    snapshot.version !== 1 ||
    !uuid(event.organizationId) ||
    !uuid(event.taskId) ||
    !uuid(event.actorId) ||
    !uuid(snapshot.projectId) ||
    (
      snapshot.assigneeId !== null &&
      !uuid(snapshot.assigneeId)
    ) ||
    typeof event.eventId !== 'string' ||
    !/^[a-zA-Z0-9-]{1,160}$/.test(event.eventId) ||
    typeof event.occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(event.occurredAt)) ||
    !Array.isArray(snapshot.alreadyNotified) ||
    snapshot.alreadyNotified.length > 2 ||
    !snapshot.alreadyNotified.every(uuid)
  ) {
    return null;
  }

  switch (event.eventType) {
    case 'TASK_CREATED':
      if (
        !priority(snapshot.priority) ||
        snapshot.previousStatus !== null ||
        snapshot.newStatus !== null
      ) return null;
      break;

    case 'TASK_ASSIGNED':
      if (
        snapshot.priority !== null ||
        !uuid(snapshot.assigneeId) ||
        snapshot.previousStatus !== null ||
        snapshot.newStatus !== null
      ) return null;
      break;

    case 'TASK_STATUS_CHANGED':
      if (
        snapshot.priority !== null ||
        !status(snapshot.previousStatus) ||
        !status(snapshot.newStatus) ||
        snapshot.previousStatus === snapshot.newStatus
      ) return null;
      break;

    default:
      return null;
  }

  return event as unknown as WorkflowTaskEvent;
}

export function resolveWorkflowTriggers(
  event: WorkflowTaskEvent,
): WorkflowTrigger[] {
  const triggers: WorkflowTrigger[] = [];
  const snapshot = event.workflow;

  if (
    event.eventType === 'TASK_CREATED' &&
    (
      snapshot.priority === TaskPriority.HIGH ||
      snapshot.priority === TaskPriority.URGENT
    )
  ) {
    triggers.push(
      WorkflowTrigger.HIGH_PRIORITY_TASK_CREATED,
    );
  }

  if (
    (
      event.eventType === 'TASK_CREATED' ||
      event.eventType === 'TASK_ASSIGNED'
    ) &&
    snapshot.assigneeId
  ) {
    triggers.push(WorkflowTrigger.TASK_ASSIGNED);
  }

  if (event.eventType === 'TASK_STATUS_CHANGED') {
    if (snapshot.newStatus === TaskStatus.IN_REVIEW) {
      triggers.push(WorkflowTrigger.TASK_ENTERED_REVIEW);
    }

    if (snapshot.newStatus === TaskStatus.DONE) {
      triggers.push(WorkflowTrigger.DEPENDENCY_UNBLOCKED);
    }
  }

  return triggers;
}

export function workflowDedupeKey(
  ruleId: string,
  eventKey: string,
  taskId: string,
  recipientId: string | null,
): string {
  return createHash('sha256')
    .update(JSON.stringify([
      ruleId,
      eventKey,
      taskId,
      recipientId,
    ]))
    .digest('hex');
}
