import { BadRequestException } from '@nestjs/common';
import { TaskPriority } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  PLANNER_LIMITS,
  validatePlannerDocument,
  validateRefinementInstruction,
  validateRequirements,
} from './planner-document.js';

function task(ref: string) {
  return {
    ref,
    title: `Task ${ref}`,
    description: null,
    priority: TaskPriority.MEDIUM,
    dueDate: null,
    checklist: [],
    subtasks: [],
  };
}

function document() {
  return { schemaVersion: 1, tasks: [task('A'), task('B')], dependencies: [] };
}

describe('planner document validation', () => {
  it('normalizes valid tasks, subtasks, checklists, dates, and dependencies', () => {
    const value = document();
    value.tasks[0]!.title = '  First task  ';
    value.tasks[0]!.dueDate = '2026-12-01T10:00:00.000Z';
    value.tasks[0]!.checklist = [{ content: '  Verify output  ' }];
    value.tasks[0]!.subtasks = [{
      ref: 'A-1', title: ' Child ', description: ' Notes ', priority: TaskPriority.LOW,
      dueDate: null, checklist: [],
    }];
    value.dependencies = [{ taskRef: 'B', blockingTaskRef: 'A' }];
    const validated = validatePlannerDocument(JSON.stringify(value));
    expect(validated.tasks[0]).toMatchObject({
      title: 'First task', checklist: [{ content: 'Verify output' }], subtasks: [{ title: 'Child' }],
    });
    expect(validated.dependencies).toEqual([{ taskRef: 'B', blockingTaskRef: 'A' }]);
  });

  it.each([
    ['unknown document field', () => ({ ...document(), extra: true })],
    ['automatic assignment', () => ({ ...document(), tasks: [{ ...task('A'), assigneeId: 'user' }] })],
    ['unknown dependency reference', () => ({ ...document(), dependencies: [{ taskRef: 'A', blockingTaskRef: 'missing' }] })],
    ['subtask dependency reference', () => ({ ...document(), tasks: [{ ...task('A'), subtasks: [{ ref: 'A-1', title: 'Child', description: null, priority: TaskPriority.MEDIUM, dueDate: null, checklist: [] }] }, task('B')], dependencies: [{ taskRef: 'B', blockingTaskRef: 'A-1' }] })],
    ['cycle', () => ({ ...document(), dependencies: [{ taskRef: 'A', blockingTaskRef: 'B' }, { taskRef: 'B', blockingTaskRef: 'A' }] })],
    ['invalid date', () => ({ ...document(), tasks: [{ ...task('A'), dueDate: 'tomorrow' }] })],
    ['control character', () => ({ ...document(), tasks: [{ ...task('A'), title: 'bad\u0000title' }] })],
  ])('rejects %s', (_name, create) => {
    expect(() => validatePlannerDocument(create())).toThrow(BadRequestException);
  });

  it('enforces root, subtask, checklist, dependency, and byte limits', () => {
    expect(() => validatePlannerDocument({
      schemaVersion: 1,
      tasks: Array.from({ length: PLANNER_LIMITS.rootTasks + 1 }, (_, index) => task(`T${index}`)),
      dependencies: [],
    })).toThrow(BadRequestException);

    const tooManySubtasks = document();
    tooManySubtasks.tasks[0]!.subtasks = Array.from({ length: 6 }, (_, index) => ({
      ref: `S${index}`, title: 'Subtask', description: null, priority: TaskPriority.MEDIUM,
      dueDate: null, checklist: [],
    }));
    expect(() => validatePlannerDocument(tooManySubtasks)).toThrow(BadRequestException);

    const oversized = JSON.stringify({
      schemaVersion: 1,
      tasks: [],
      dependencies: [],
      padding: 'x'.repeat(PLANNER_LIMITS.documentBytes),
    });
    expect(() => validatePlannerDocument(oversized)).toThrow(BadRequestException);
  });

  it('bounds requirements and refinement instructions', () => {
    expect(validateRequirements('  Build a release plan  ')).toBe('Build a release plan');
    expect(validateRefinementInstruction('  Improve security  ')).toBe('Improve security');
    expect(() => validateRequirements('x'.repeat(3_001))).toThrow(BadRequestException);
    expect(() => validateRefinementInstruction('x'.repeat(2_001))).toThrow(BadRequestException);
  });
});
