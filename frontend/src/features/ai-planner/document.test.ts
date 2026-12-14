import { describe, expect, it } from 'vitest'
import {
  createRootTask,
  createSubtask,
  removeRootTask,
  hasDependencyCycle,
  validateDocument,
} from './document'
import {
  emptyPlannerDocument,
  isActiveJob,
} from './types'
import type {
  PlannerDocument,
} from './types'

function fixture(): PlannerDocument {
  return {
    schemaVersion: 1,
    tasks: [
      { ...createRootTask(), ref: 'a', title: 'Backend API' },
      { ...createRootTask(), ref: 'b', title: 'Frontend' },
      { ...createRootTask(), ref: 'c', title: 'Testing' },
    ],
    dependencies: [],
  }
}

describe('AI planner document validation', () => {
  it('accepts an empty draft', () => {
    expect(validateDocument(emptyPlannerDocument())).toBeNull()
  })

  it('accepts a valid project plan', () => {
    expect(validateDocument(fixture())).toBeNull()
  })

  it('creates independent task references', () => {
    expect(createRootTask().ref).not.toBe(createRootTask().ref)
  })

  it('rejects blank task titles', () => {
    const document = fixture()
    document.tasks[0].title = '   '
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects titles above the character limit', () => {
    const document = fixture()
    document.tasks[0].title = 'a'.repeat(201)
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects unsupported control characters', () => {
    const document = fixture()
    document.tasks[0].title = `Invalid${String.fromCharCode(0)}title`
    expect(validateDocument(document)).not.toBeNull()
  })

  it('accepts valid multiline descriptions', () => {
    const document = fixture()
    document.tasks[0].description = 'First line\nSecond line'
    expect(validateDocument(document)).toBeNull()
  })

  it('rejects duplicate task references', () => {
    const document = fixture()
    document.tasks[1].ref = document.tasks[0].ref
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects more than ten root tasks', () => {
    const document = fixture()
    document.tasks = Array.from({ length: 11 }, (_, index) => ({
      ...createRootTask(),
      title: `Task ${index}`,
    }))
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects more than five subtasks per root', () => {
    const document = fixture()
    document.tasks[0].subtasks = Array.from({ length: 6 }, (_, index) => ({
      ...createSubtask(),
      title: `Subtask ${index}`,
    }))
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects more than twenty total subtasks', () => {
    const document = fixture()
    document.tasks = Array.from({ length: 5 }, (_, index) => ({
      ...createRootTask(),
      title: `Root ${index}`,
      subtasks: Array.from({ length: 5 }, (_, subIndex) => ({
        ...createSubtask(),
        title: `Subtask ${subIndex}`,
      })),
    }))
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects empty checklist items', () => {
    const document = fixture()
    document.tasks[0].checklist = [{ content: '' }]
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects more than ten checklist items per task', () => {
    const document = fixture()
    document.tasks[0].checklist = Array.from({ length: 11 }, (_, index) => ({
      content: `Item ${index}`,
    }))
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects invalid due dates', () => {
    const document = fixture()
    document.tasks[0].dueDate = 'invalid-date'
    expect(validateDocument(document)).not.toBeNull()
  })

  it('accepts canonical UTC due dates', () => {
    const document = fixture()
    document.tasks[0].dueDate = '2027-01-01T00:00:00.000Z'
    expect(validateDocument(document)).toBeNull()
  })

  it('accepts acyclic dependencies', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'b', blockingTaskRef: 'a' },
      { taskRef: 'c', blockingTaskRef: 'b' },
    ]
    expect(hasDependencyCycle(document)).toBe(false)
    expect(validateDocument(document)).toBeNull()
  })

  it('rejects circular dependencies', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'a', blockingTaskRef: 'b' },
      { taskRef: 'b', blockingTaskRef: 'c' },
      { taskRef: 'c', blockingTaskRef: 'a' },
    ]
    expect(hasDependencyCycle(document)).toBe(true)
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects self dependencies', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'a', blockingTaskRef: 'a' },
    ]
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects dependencies on missing tasks', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'a', blockingTaskRef: 'missing' },
    ]
    expect(validateDocument(document)).not.toBeNull()
  })

  it('rejects duplicate dependencies', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'a', blockingTaskRef: 'b' },
      { taskRef: 'a', blockingTaskRef: 'b' },
    ]
    expect(validateDocument(document)).not.toBeNull()
  })

  it('removes dependencies associated with a deleted task', () => {
    const document = fixture()
    document.dependencies = [
      { taskRef: 'a', blockingTaskRef: 'b' },
      { taskRef: 'c', blockingTaskRef: 'a' },
      { taskRef: 'c', blockingTaskRef: 'b' },
    ]

    const next = removeRootTask(document, 'a')

    expect(next.tasks).toHaveLength(2)
    expect(next.dependencies).toEqual([
      { taskRef: 'c', blockingTaskRef: 'b' },
    ])

    expect(document.tasks).toHaveLength(3)
    expect(validateDocument(next)).toBeNull()
  })
})

describe('AI planner job lifecycle', () => {
  it('recognizes active jobs', () => {
    expect(isActiveJob('PENDING')).toBe(true)
    expect(isActiveJob('QUEUED')).toBe(true)
    expect(isActiveJob('RUNNING')).toBe(true)
  })

  it('recognizes terminal jobs', () => {
    expect(isActiveJob('SUCCEEDED')).toBe(false)
    expect(isActiveJob('FAILED')).toBe(false)
    expect(isActiveJob('CANCELLED')).toBe(false)
    expect(isActiveJob('STALE')).toBe(false)
  })
})
