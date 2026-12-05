import { PLANNER_LIMITS } from './types'
import type {
  PlannerDocument,
  PlannerRootTask,
  PlannerSubtask,
} from './types'

export function createSubtask(): PlannerSubtask {
  return {
    ref: crypto.randomUUID(),
    title: '',
    description: null,
    priority: 'MEDIUM',
    dueDate: null,
    checklist: [],
  }
}

export function createRootTask(): PlannerRootTask {
  return {
    ...createSubtask(),
    subtasks: [],
  }
}

export function removeRootTask(
  document: PlannerDocument,
  ref: string,
): PlannerDocument {
  return {
    ...document,
    tasks: document.tasks.filter((task) => task.ref !== ref),
    dependencies: document.dependencies.filter(
      (edge) =>
        edge.taskRef !== ref &&
        edge.blockingTaskRef !== ref,
    ),
  }
}

export function hasDependencyCycle(
  document: PlannerDocument,
): boolean {
  const graph = new Map<string, string[]>()

  for (const edge of document.dependencies) {
    graph.set(edge.taskRef, [
      ...(graph.get(edge.taskRef) ?? []),
      edge.blockingTaskRef,
    ])
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()

  function visit(ref: string): boolean {
    if (visiting.has(ref)) return true
    if (visited.has(ref)) return false

    visiting.add(ref)

    for (const next of graph.get(ref) ?? []) {
      if (visit(next)) return true
    }

    visiting.delete(ref)
    visited.add(ref)

    return false
  }

  return document.tasks.some((task) => visit(task.ref))
}

function validText(
  value: unknown,
  max: number,
  multiline = false,
): boolean {
  if (typeof value !== 'string') return false

  const text = value.trim()

  if (!text || [...text].length > max) return false

  return ![...text].some((character) => {
    const code = character.charCodeAt(0)

    if (multiline && [9, 10, 13].includes(code)) {
      return false
    }

    return code < 32 || (code >= 127 && code <= 159)
  })
}

export function validateDocument(
  document: PlannerDocument,
): string | null {
  if (
    document.schemaVersion !== 1 ||
    !Array.isArray(document.tasks) ||
    !Array.isArray(document.dependencies)
  ) {
    return 'Invalid planning document.'
  }

  if (document.tasks.length > PLANNER_LIMITS.rootTasks) {
    return 'Maximum 10 root tasks allowed.'
  }

  const refs = new Set<string>()
  const rootRefs = new Set(document.tasks.map((task) => task.ref))

  let subtasks = 0
  let checklistItems = 0

  function validateTask(task: PlannerSubtask): string | null {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(task.ref) ||
      refs.has(task.ref)
    ) {
      return 'Invalid or duplicate task reference.'
    }

    refs.add(task.ref)

    if (!validText(task.title, 200)) {
      return 'Every task needs a valid title of up to 200 characters.'
    }

    if (
      task.description !== null &&
      !validText(task.description, 5000, true)
    ) {
      return 'Invalid task description.'
    }

    if (
      !['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(task.priority)
    ) {
      return 'Invalid task priority.'
    }

    if (task.dueDate !== null) {
      const date = new Date(task.dueDate)

      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString() !== task.dueDate
      ) {
        return 'Invalid due date.'
      }
    }

    if (
      !Array.isArray(task.checklist) ||
      task.checklist.length > PLANNER_LIMITS.checklistItemsPerTask
    ) {
      return 'Maximum 10 checklist items per task allowed.'
    }

    checklistItems += task.checklist.length

    for (const item of task.checklist) {
      if (!validText(item.content, 500)) {
        return 'Every checklist item needs valid content.'
      }
    }

    return null
  }

  for (const task of document.tasks) {
    const error = validateTask(task)
    if (error) return error

    if (
      !Array.isArray(task.subtasks) ||
      task.subtasks.length > PLANNER_LIMITS.subtasksPerRoot
    ) {
      return 'Maximum 5 subtasks per root task allowed.'
    }

    subtasks += task.subtasks.length

    for (const subtask of task.subtasks) {
      const error = validateTask(subtask)
      if (error) return error
    }
  }

  if (subtasks > PLANNER_LIMITS.totalSubtasks) {
    return 'Maximum 20 subtasks per plan allowed.'
  }

  if (checklistItems > PLANNER_LIMITS.totalChecklistItems) {
    return 'Maximum 60 checklist items per plan allowed.'
  }

  if (document.dependencies.length > PLANNER_LIMITS.rootDependencies) {
    return 'Maximum 20 dependencies allowed.'
  }

  const edges = new Set<string>()

  for (const edge of document.dependencies) {
    const key = `${edge.taskRef}:${edge.blockingTaskRef}`

    if (
      edge.taskRef === edge.blockingTaskRef ||
      !rootRefs.has(edge.taskRef) ||
      !rootRefs.has(edge.blockingTaskRef) ||
      edges.has(key)
    ) {
      return 'Invalid or duplicate dependency.'
    }

    edges.add(key)
  }

  if (hasDependencyCycle(document)) {
    return 'Circular dependencies are not allowed.'
  }

  if (
    new TextEncoder().encode(JSON.stringify(document)).length >
    PLANNER_LIMITS.documentBytes
  ) {
    return 'Planning document exceeds the maximum size.'
  }

  return null
}
