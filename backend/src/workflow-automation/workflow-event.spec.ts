import { randomUUID } from 'node:crypto';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  parseWorkflowEvent,
  resolveWorkflowTriggers,
  workflowDedupeKey,
} from './workflow-event.js';

function fixture() {
  return {
    eventId: `created-${randomUUID()}`,
    organizationId: randomUUID(),
    taskId: randomUUID(),
    actorId: randomUUID(),
    eventType: 'TASK_CREATED',
    occurredAt: new Date().toISOString(),
    workflow: {
      version: 1,
      projectId: randomUUID(),
      priority: 'HIGH',
      assigneeId: null as string | null,
      previousStatus: null as string | null,
      newStatus: null as string | null,
      alreadyNotified: [] as string[],
    },
  };
}

describe('Workflow task event snapshots', () => {
  it.each(['HIGH', 'URGENT'])(
    'matches high-priority creation: %s',
    value => {
      const event = fixture();
      event.workflow.priority = value;

      expect(resolveWorkflowTriggers(
        parseWorkflowEvent(event)!,
      )).toEqual(['HIGH_PRIORITY_TASK_CREATED']);
    },
  );

  it('ignores ordinary task creation', () => {
    const event = fixture();
    event.workflow.priority = 'MEDIUM';

    expect(resolveWorkflowTriggers(
      parseWorkflowEvent(event)!,
    )).toEqual([]);
  });

  it('matches assignment on task creation', () => {
    const event = fixture();
    event.workflow.assigneeId = randomUUID();

    expect(resolveWorkflowTriggers(
      parseWorkflowEvent(event)!,
    )).toEqual([
      'HIGH_PRIORITY_TASK_CREATED',
      'TASK_ASSIGNED',
    ]);
  });

  it('matches an assignment change', () => {
    const event = fixture();

    const assigned = {
      ...event,
      eventType: 'TASK_ASSIGNED',
      workflow: {
        ...event.workflow,
        priority: null,
        assigneeId: randomUUID(),
      },
    };

    expect(resolveWorkflowTriggers(
      parseWorkflowEvent(assigned)!,
    )).toEqual(['TASK_ASSIGNED']);
  });

  it.each([
    ['IN_PROGRESS', 'IN_REVIEW', 'TASK_ENTERED_REVIEW'],
    ['IN_REVIEW', 'DONE', 'DEPENDENCY_UNBLOCKED'],
  ])(
    'matches transition %s -> %s',
    (previousStatus, newStatus, expected) => {
      const event = fixture();

      const changed = {
        ...event,
        eventType: 'TASK_STATUS_CHANGED',
        workflow: {
          ...event.workflow,
          priority: null,
          previousStatus,
          newStatus,
        },
      };

      expect(resolveWorkflowTriggers(
        parseWorkflowEvent(changed)!,
      )).toEqual([expected]);
    },
  );

  it('ignores legacy events without snapshots', () => {
    expect(parseWorkflowEvent({
      ...fixture(),
      workflow: undefined,
    })).toBeNull();
  });

  it('rejects invalid event scope', () => {
    expect(parseWorkflowEvent({
      ...fixture(),
      organizationId: 'invalid',
    })).toBeNull();
  });

  it('rejects invalid notification recipients', () => {
    const event = fixture();
    event.workflow.alreadyNotified = ['invalid'];

    expect(parseWorkflowEvent(event)).toBeNull();
  });

  it('rejects unsupported snapshot versions', () => {
    const event = fixture();
    event.workflow.version = 2;

    expect(parseWorkflowEvent(event)).toBeNull();
  });

  it('rejects invalid or unchanged status transitions', () => {
    const event = fixture();

    for (const newStatus of ['TODO', 'INVALID']) {
      expect(parseWorkflowEvent({
        ...event,
        eventType: 'TASK_STATUS_CHANGED',
        workflow: {
          ...event.workflow,
          priority: null,
          previousStatus: 'TODO',
          newStatus,
        },
      })).toBeNull();
    }
  });

  it('creates deterministic execution deduplication keys', () => {
    const args = [
      randomUUID(),
      `event-${randomUUID()}`,
      randomUUID(),
      randomUUID(),
    ] as const;

    const a = workflowDedupeKey(...args);

    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(workflowDedupeKey(...args)).toBe(a);

    expect(workflowDedupeKey(
      args[0], args[1], args[2], randomUUID(),
    )).not.toBe(a);
  });
});
