import { describe, expect, it } from 'vitest';
import { AiPlanningJobAction, TaskPriority } from '@prisma/client';
import {
  validateProviderInput,
  validateProviderDocument,
} from './ai-planning-provider-validation.js';
import {
  emptyPlannerDocument,
  type PlannerDocument,
} from './planner-document.js';

function task(ref: string) {
  return {
    ref,
    title: 'Plan project activities',
    description: null,
    priority: TaskPriority.HIGH,
    dueDate: null,
    checklist: [{ content: 'Review scope' }],
    subtasks: [],
  };
}

function existing(): PlannerDocument {
  return {
    schemaVersion: 1,
    tasks: [task('a'), task('b')],
    dependencies: [{
      taskRef: 'b',
      blockingTaskRef: 'a',
    }],
  };
}

function initial() {
  return {
    action: AiPlanningJobAction.GENERATE,
    requirements: 'Organize a university research conference',
    instruction: null,
    baseDocument: emptyPlannerDocument(),
  };
}

describe('General-purpose AI provider input validation', () => {
  it('accepts non-software project requirements', () => {
    expect(validateProviderInput(initial())).toEqual(initial());
  });

  it.each([
    AiPlanningJobAction.ADD,
    AiPlanningJobAction.IMPROVE,
    AiPlanningJobAction.REGENERATE,
  ])('accepts valid %s input', (action) => {
    const input = {
      ...initial(),
      action,
      instruction: 'Include additional validation activities',
      baseDocument: existing(),
    };

    expect(validateProviderInput(input)).toEqual(input);
  });

  it('rejects an unknown action', () => {
    expect(() => validateProviderInput({
      ...initial(),
      action: 'UNKNOWN',
    })).toThrow();
  });

  it('rejects unexpected input fields', () => {
    expect(() => validateProviderInput({
      ...initial(),
      organizationId: 'unexpected',
    })).toThrow();
  });

  it('rejects oversized requirements', () => {
    expect(() => validateProviderInput({
      ...initial(),
      requirements: 'x'.repeat(3001),
    })).toThrow();
  });

  it('rejects blank requirements', () => {
    expect(() => validateProviderInput({
      ...initial(),
      requirements: '   ',
    })).toThrow();
  });

  it('rejects missing refinement instructions', () => {
    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      baseDocument: existing(),
    })).toThrow();
  });

  it('rejects oversized refinement instructions', () => {
    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      instruction: 'x'.repeat(2001),
      baseDocument: existing(),
    })).toThrow();
  });

  it('rejects refinement of an empty plan', () => {
    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      instruction: 'Improve testing',
    })).toThrow();
  });

  it('rejects initial generation over a nonempty plan', () => {
    expect(() => validateProviderInput({
      ...initial(),
      baseDocument: existing(),
    })).toThrow();
  });

  it('rejects malformed existing documents', () => {
    const base = existing();
    base.tasks[1]!.ref = 'a';

    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.ADD,
      instruction: 'Add testing',
      baseDocument: base,
    })).toThrow();
  });

  it('rejects cyclic dependencies', () => {
    const base = existing();

    base.dependencies.push({
      taskRef: 'a',
      blockingTaskRef: 'b',
    });

    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      instruction: 'Improve the plan',
      baseDocument: base,
    })).toThrow();
  });

  it('rejects provider context exceeding the byte limit', () => {
    const base = existing();

    base.tasks = Array.from({ length: 8 }, (_, index) => ({
      ...task('large-' + index),
      description: 'x'.repeat(5000),
    }));

    base.dependencies = [];

    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      instruction: 'Improve the plan',
      baseDocument: base,
    })).toThrow('Planning context exceeds');
  });
});

describe('AI provider output preservation', () => {
  it('accepts additional root tasks without modifying existing content', () => {
    const base = existing();
    const result = structuredClone(base);

    result.tasks.push(task('c'));

    expect(validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      result,
    )).toEqual(result);
  });

  it('rejects deletion of existing tasks', () => {
    const base = existing();
    const result = structuredClone(base);

    result.tasks = [task('b'), task('c'), task('d')];
    result.dependencies = [];

    expect(() => validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      result,
    )).toThrow();
  });

  it('rejects modification of existing tasks', () => {
    const base = existing();
    const result = structuredClone(base);

    result.tasks[0]!.title = 'Changed title';
    result.tasks.push(task('c'));

    expect(() => validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      result,
    )).toThrow();
  });

  it('rejects removal of existing checklists', () => {
    const base = existing();
    const result = structuredClone(base);

    result.tasks[0]!.checklist = [];
    result.tasks.push(task('c'));

    expect(() => validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      result,
    )).toThrow();
  });

  it('rejects removal of existing dependencies', () => {
    const base = existing();
    const result = structuredClone(base);

    result.dependencies = [];
    result.tasks.push(task('c'));

    expect(() => validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      result,
    )).toThrow();
  });

  it('rejects an unchanged ADD result', () => {
    const base = existing();

    expect(() => validateProviderDocument(
      AiPlanningJobAction.ADD,
      base,
      base,
    )).toThrow();
  });

  it('permits legitimate refinement of existing tasks', () => {
    const base = existing();
    const result = structuredClone(base);

    result.tasks[0]!.title = 'Improved project planning';

    expect(validateProviderDocument(
      AiPlanningJobAction.IMPROVE,
      base,
      result,
    )).toEqual(result);
  });

  it('rejects empty generated plans', () => {
    expect(() => validateProviderDocument(
      AiPlanningJobAction.GENERATE,
      emptyPlannerDocument(),
      emptyPlannerDocument(),
    )).toThrow();
  });
});

describe('Conservative provider context budget', () => {
  it('rejects context below the transport limit but above the local provider budget', () => {
    const base = existing();

    base.tasks = Array.from({ length: 3 }, (_, index) => ({
      ...task('budget-' + index),
      description: 'x'.repeat(4500),
    }));

    base.dependencies = [];

    expect(() => validateProviderInput({
      ...initial(),
      action: AiPlanningJobAction.IMPROVE,
      instruction: 'Improve project planning',
      baseDocument: base,
    })).toThrow('Planning context exceeds');
  });
});
