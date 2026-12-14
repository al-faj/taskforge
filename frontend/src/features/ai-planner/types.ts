export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'

export type PlannerChecklistItem = {
  content: string
}

export type PlannerSubtask = {
  ref: string
  title: string
  description: string | null
  priority: TaskPriority
  dueDate: string | null
  checklist: PlannerChecklistItem[]
}

export type PlannerRootTask = PlannerSubtask & {
  subtasks: PlannerSubtask[]
}

export type PlannerDependency = {
  taskRef: string
  blockingTaskRef: string
}

export type PlannerDocument = {
  schemaVersion: 1
  tasks: PlannerRootTask[]
  dependencies: PlannerDependency[]
}

export type DraftStatus = 'DRAFT' | 'APPROVED'

export type JobStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'STALE'

export type AiPlanningDraft = {
  id: string
  organizationId: string
  projectId: string
  createdById: string
  status: DraftStatus
  requirements: string
  currentVersion: number
  document: string
  createdAt: string
  updatedAt: string
  approvedAt: string | null
}

export type AiPlanningJob = {
  id: string
  organizationId: string
  projectId: string
  draftId: string
  requestedById: string
  action: string
  status: JobStatus
  reservationStatus: string
  baseVersion: number
  resultVersion: number | null
  errorCode: string | null
  cancelRequestedAt: string | null
  startedAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

export type AiDraftApproval = {
  draftId: string
  taskIds: string[]
  alreadyApproved: boolean
}

export type AiPlanningUsage = {
  scope: string
  limit: number
  usedRequests: number
  reservedRequests: number
  inFlight: number
  inputTokens: number
  outputTokens: number
  bucketStart: string
}

export const PLANNER_LIMITS = {
  rootTasks: 10,
  subtasksPerRoot: 5,
  totalSubtasks: 20,
  checklistItemsPerTask: 10,
  totalChecklistItems: 60,
  rootDependencies: 20,
  requirementsCharacters: 3000,
  refinementCharacters: 2000,
  documentBytes: 128 * 1024,
} as const

export function isActiveJob(status: JobStatus): boolean {
  return (
    status === 'PENDING' ||
    status === 'QUEUED' ||
    status === 'RUNNING'
  )
}

export function emptyPlannerDocument(): PlannerDocument {
  return {
    schemaVersion: 1,
    tasks: [],
    dependencies: [],
  }
}
