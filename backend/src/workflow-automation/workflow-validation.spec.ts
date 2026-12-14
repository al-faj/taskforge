import { describe, expect, it } from 'vitest';

import {
  WorkflowTrigger,
  WorkflowAction,
} from '@prisma/client';

import {
  validateWorkflowRule,
} from './workflow-validation.js';

describe('Workflow rule validation', () => {
  const pairs = [
    ['HIGH_PRIORITY_TASK_CREATED', 'NOTIFY_PROJECT_MANAGERS'],
    ['TASK_ENTERED_REVIEW', 'NOTIFY_PROJECT_MANAGERS'],
    ['TASK_ASSIGNED', 'NOTIFY_ASSIGNEE'],
    ['TASK_OVERDUE', 'NOTIFY_PROJECT_MANAGERS'],
    ['DEPENDENCY_UNBLOCKED', 'NOTIFY_UNBLOCKED_ASSIGNEE'],
  ];

  it.each(pairs)(
    'accepts supported pair %s -> %s',
    (trigger, action) => {
      expect(validateWorkflowRule(trigger, action))
        .toEqual({ trigger, action });
    },
  );

  it.each([
    [null, null],
    [{}, 'NOTIFY_ASSIGNEE'],
    ['TASK_ASSIGNED', 'EXECUTE_SCRIPT'],
    ['UNKNOWN_TRIGGER', 'NOTIFY_ASSIGNEE'],
    ['TASK_ASSIGNED', 'NOTIFY_PROJECT_MANAGERS'],
    ['TASK_OVERDUE', 'NOTIFY_ASSIGNEE'],
    ['__proto__', 'NOTIFY_ASSIGNEE'],
  ])(
    'rejects unsupported rule %s -> %s',
    (trigger, action) => {
      expect(() => validateWorkflowRule(trigger, action))
        .toThrow('Invalid workflow trigger or action');
    },
  );

  it('enforces every unsupported enum combination', () => {
    for (const trigger of Object.values(WorkflowTrigger)) {
      for (const action of Object.values(WorkflowAction)) {
        const supported = pairs.some(pair =>
          pair[0] === trigger && pair[1] === action,
        );

        if (!supported) {
          expect(() => validateWorkflowRule(trigger, action))
            .toThrow();
        }
      }
    }
  });
});
