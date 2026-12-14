import { BadRequestException } from '@nestjs/common';
import { TaskPriority } from '@prisma/client';
import {
  containsUnsupportedControlCharacters,
  unicodeCodePointLength,
} from '../common/validation/input-validation.js';

export const PLANNER_LIMITS = {
  rootTasks: 10,
  subtasksPerRoot: 5,
  totalSubtasks: 20,
  checklistItemsPerTask: 10,
  totalChecklistItems: 60,
  rootDependencies: 20,
  requirementsCharacters: 3_000,
  refinementCharacters: 2_000,
  documentBytes: 128 * 1024,
  retainedVersions: 20,
} as const;

export type PlannerChecklistItem = { content: string };

export type PlannerSubtask = {
  ref: string;
  title: string;
  description: string | null;
  priority: TaskPriority;
  dueDate: string | null;
  checklist: PlannerChecklistItem[];
};

export type PlannerRootTask = PlannerSubtask & {
  subtasks: PlannerSubtask[];
};

export type PlannerDependency = {
  taskRef: string;
  blockingTaskRef: string;
};

export type PlannerDocument = {
  schemaVersion: 1;
  tasks: PlannerRootTask[];
  dependencies: PlannerDependency[];
};

const EMPTY_DOCUMENT: PlannerDocument = {
  schemaVersion: 1,
  tasks: [],
  dependencies: [],
};

const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PRIORITIES = new Set(Object.values(TaskPriority));

export type PlannerValidationReason =
  | 'INVALID_STRUCTURE'
  | 'INVALID_STRING'
  | 'INVALID_DATE'
  | 'INVALID_REFERENCE'
  | 'INVALID_PRIORITY'
  | 'CHECKLIST_LIMIT'
  | 'SUBTASK_LIMIT'
  | 'DUPLICATE_REFERENCE'
  | 'INVALID_DEPENDENCY'
  | 'DUPLICATE_DEPENDENCY'
  | 'CYCLIC_DEPENDENCY'
  | 'DOCUMENT_LIMIT'
  | 'TOTAL_ITEM_LIMIT';

export class PlannerDocumentValidationError extends BadRequestException {
  constructor(readonly reason: PlannerValidationReason) {
    super('Invalid planner document');
  }
}

function invalid(reason: PlannerValidationReason = 'INVALID_STRUCTURE'): never {
  throw new PlannerDocumentValidationError(reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
): void {
  const expected = new Set(required);
  const keys = Object.keys(value);
  if (keys.length !== expected.size || keys.some((key) => !expected.has(key))) {
    invalid();
  }
}

function cleanString(
  value: unknown,
  maximum: number,
  allowMultiline = false,
): string {
  if (typeof value !== 'string') invalid('INVALID_STRING');
  const clean = value.trim();
  if (
    clean === '' ||
    unicodeCodePointLength(clean) > maximum ||
    containsUnsupportedControlCharacters(clean, allowMultiline)
  ) {
    invalid('INVALID_STRING');
  }
  return clean;
}

function nullableDescription(value: unknown): string | null {
  if (value === null) return null;
  return cleanString(value, 5_000, true);
}

function nullableDate(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') invalid('INVALID_DATE');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    invalid('INVALID_DATE');
  }
  return value;
}

function reference(value: unknown): string {
  if (typeof value !== 'string' || !REF_PATTERN.test(value)) invalid('INVALID_REFERENCE');
  return value;
}

function checklist(value: unknown): PlannerChecklistItem[] {
  if (!Array.isArray(value) || value.length > PLANNER_LIMITS.checklistItemsPerTask) {
    invalid('CHECKLIST_LIMIT');
  }
  return value.map((entry) => {
    if (!isRecord(entry)) invalid();
    exactKeys(entry, ['content']);
    return { content: cleanString(entry.content, 500) };
  });
}

function baseTask(value: unknown): PlannerSubtask {
  if (!isRecord(value)) invalid();
  exactKeys(value, [
    'ref',
    'title',
    'description',
    'priority',
    'dueDate',
    'checklist',
  ]);
  if (typeof value.priority !== 'string' || !PRIORITIES.has(value.priority as TaskPriority)) {
    invalid('INVALID_PRIORITY');
  }
  return {
    ref: reference(value.ref),
    title: cleanString(value.title, 200),
    description: nullableDescription(value.description),
    priority: value.priority as TaskPriority,
    dueDate: nullableDate(value.dueDate),
    checklist: checklist(value.checklist),
  };
}

function rootTask(value: unknown): PlannerRootTask {
  if (!isRecord(value)) invalid();
  exactKeys(value, [
    'ref',
    'title',
    'description',
    'priority',
    'dueDate',
    'checklist',
    'subtasks',
  ]);
  if (!Array.isArray(value.subtasks) || value.subtasks.length > PLANNER_LIMITS.subtasksPerRoot) {
    invalid('SUBTASK_LIMIT');
  }
  const { subtasks, ...base } = value;
  return {
    ...baseTask(base),
    subtasks: subtasks.map(baseTask),
  };
}

function dependency(value: unknown): PlannerDependency {
  if (!isRecord(value)) invalid();
  exactKeys(value, ['taskRef', 'blockingTaskRef']);
  return {
    taskRef: reference(value.taskRef),
    blockingTaskRef: reference(value.blockingTaskRef),
  };
}

function assertReferencesAndCycles(document: PlannerDocument): void {
  const allRefs = new Set<string>();
  const rootRefs = new Set<string>();
  let subtasks = 0;
  let checklistItems = 0;

  for (const task of document.tasks) {
    if (allRefs.has(task.ref)) invalid('DUPLICATE_REFERENCE');
    allRefs.add(task.ref);
    rootRefs.add(task.ref);
    checklistItems += task.checklist.length;
    subtasks += task.subtasks.length;
    for (const subtask of task.subtasks) {
      if (allRefs.has(subtask.ref)) invalid('DUPLICATE_REFERENCE');
      allRefs.add(subtask.ref);
      checklistItems += subtask.checklist.length;
    }
  }

  if (
    subtasks > PLANNER_LIMITS.totalSubtasks ||
    checklistItems > PLANNER_LIMITS.totalChecklistItems
  ) {
    invalid('TOTAL_ITEM_LIMIT');
  }

  const edges = new Set<string>();
  const graph = new Map<string, string[]>();
  for (const edge of document.dependencies) {
    if (
      edge.taskRef === edge.blockingTaskRef ||
      !rootRefs.has(edge.taskRef) ||
      !rootRefs.has(edge.blockingTaskRef)
    ) {
      invalid('INVALID_DEPENDENCY');
    }
    const key = `${edge.taskRef}\u0000${edge.blockingTaskRef}`;
    if (edges.has(key)) invalid('DUPLICATE_DEPENDENCY');
    edges.add(key);
    graph.set(edge.taskRef, [
      ...(graph.get(edge.taskRef) ?? []),
      edge.blockingTaskRef,
    ]);
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): void => {
    if (visiting.has(node)) invalid('CYCLIC_DEPENDENCY');
    if (visited.has(node)) return;
    visiting.add(node);
    for (const next of graph.get(node) ?? []) visit(next);
    visiting.delete(node);
    visited.add(node);
  };
  for (const task of document.tasks) visit(task.ref);
}

export function emptyPlannerDocument(): PlannerDocument {
  return structuredClone(EMPTY_DOCUMENT);
}

export function validatePlannerDocument(input: unknown): PlannerDocument {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > PLANNER_LIMITS.documentBytes) invalid('DOCUMENT_LIMIT');
    try {
      parsed = JSON.parse(input) as unknown;
    } catch {
      invalid();
    }
  }
  if (!isRecord(parsed)) invalid();
  exactKeys(parsed, ['schemaVersion', 'tasks', 'dependencies']);
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.tasks) || !Array.isArray(parsed.dependencies)) {
    invalid();
  }
  if (
    parsed.tasks.length > PLANNER_LIMITS.rootTasks ||
    parsed.dependencies.length > PLANNER_LIMITS.rootDependencies
  ) {
    invalid('DOCUMENT_LIMIT');
  }
  const document: PlannerDocument = {
    schemaVersion: 1,
    tasks: parsed.tasks.map(rootTask),
    dependencies: parsed.dependencies.map(dependency),
  };
  assertReferencesAndCycles(document);
  if (Buffer.byteLength(JSON.stringify(document), 'utf8') > PLANNER_LIMITS.documentBytes) {
    invalid();
  }
  return document;
}

export function validateRequirements(requirements: string): string {
  return cleanString(requirements, PLANNER_LIMITS.requirementsCharacters, true);
}

export function validateRefinementInstruction(instruction: string): string {
  return cleanString(instruction, PLANNER_LIMITS.refinementCharacters, true);
}
