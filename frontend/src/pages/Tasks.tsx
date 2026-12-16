import { isMobileViewport, canDismissMobile } from '../lib/mobile-dismiss'
import './TasksPremium.css'
import { renderDiscussionMarkdown } from './task-discussion-markdown'
import { shouldGroupAdjacentMessages } from '../features/discussions/message-grouping'
import '../features/discussions/DiscussionsPolishOne.css'
import '../features/discussions/ThreadReplyContext.css'
import type { SearchTarget } from '../lib/search-target'
import KanbanBoard from '../components/KanbanBoard'
import TimelineWorkspace from './ProjectTimeline'
import { gql } from '@apollo/client'
import { useMutation, useQuery } from '@apollo/client/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { DirectoryAvatar } from '../components/DirectoryAvatar'
import { useAvatarDirectory, type AvatarDirectory } from '../components/avatar-directory'
import { TaskDetailsPanel } from './LazyTaskDetailsPanel'
import './workspace-pages.css'
import { MY_ORGANIZATIONS, ORGANIZATION_MEMBERS, ORGANIZATION_PROJECTS, SEARCH_PROJECT_TASKS, TASK_PROJECT_MEMBERS } from './tasks.graphql'
import { validateOptionalText, validateRequiredText } from '../utils/validation'
import { isCommentSendKey } from '../lib/comment-send-key'
import { taskCommentMentionFragment } from '../lib/task-comment-mentions'
import { AttachmentComposer, AttachmentList } from '../features/discussions/DiscussionAttachments'
import { useAttachmentSession, useDiscussionAttachments, useDiscussionFileList } from '../features/discussions/use-discussion-attachments'
import { assertAttachmentSession, type Scope } from '../features/discussions/discussion-attachment-api'

type Organization = { id: string; name: string; slug: string }
type Project = { id: string; organizationId: string; name: string; status: string }

export type Task = {
  id: string
  organizationId: string
  projectId: string
  parentId?: string | null
  title: string
  description: string | null
  status: TaskStatus
  priority: TaskPriority
  createdById: string
  assigneeId: string | null
  dueDate: string | null
  createdAt: string
  updatedAt: string
}

type TaskPage = {
  tasks: Task[]
  totalCount: number
  hasNextPage: boolean
  limit: number
  offset: number
}

type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE'
type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'

type OrganizationsData = { myOrganizations: Organization[] }
type OrganizationRole = 'ADMIN' | 'MANAGER' | 'EMPLOYEE'
type OrganizationMember = {
  id?: string
  role: OrganizationRole
  user: {
    id: string
    name: string
    email: string
  }
}
type OrganizationMembersData = { organizationMembers: OrganizationMember[] }
type ProjectsData = { projects: Project[] }
type ProjectMembersData = { projectMembers: { userId: string }[] }
type SearchTasksData = { searchProjectTasks: TaskPage }

type TaskComment = {
  id: string
  content: string
  createdAt: string
  authorId: string
  parentId?: string | null
  deletedAt?: string | null
  pinnedAt?: string | null
  mentionedUserIds?: string[]
  author?: { id: string; name: string }
}

type TaskCommentsPageData = {
  items: TaskComment[]
  parents: TaskComment[]
  nextCursor: string | null
  hasMore: boolean
}

type TaskCommentsData = {
  taskComments: TaskCommentsPageData
}

type SearchTasksVariables = {
  organizationId: string
  projectId: string
  filters: {
    status?: TaskStatus
    priority?: TaskPriority
    search?: string
    sortBy: 'CREATED_AT'
    sortDirection: 'DESC'
    limit: number
    offset: number
  }
}

type CreateTaskVariables = {
  input: {
    organizationId: string
    projectId: string
    title: string
    description?: string | null
    priority: TaskPriority
    dueDate?: string | null
    assigneeId?: string | null
  }
}

type ChangeStatusVariables = {
  input: {
    organizationId: string
    taskId: string
    status: TaskStatus
    expectedStatus: TaskStatus
  }
}

type DeleteTaskVariables = {
  organizationId: string
  taskId: string
}

const CREATE_TASK = gql`
  mutation CreateTask($input: CreateTaskInput!) {
    createTask(input: $input) {
      id
      organizationId
      projectId
      title
      description
      status
      priority
      createdById
      assigneeId
      dueDate
      createdAt
      updatedAt
    }
  }
`

const CHANGE_TASK_STATUS = gql`
  mutation ChangeTaskStatus($input: ChangeTaskStatusInput!) {
    changeTaskStatus(input: $input) {
      id
      organizationId
      projectId
      title
      description
      status
      priority
      createdById
      assigneeId
      dueDate
      createdAt
      updatedAt
    }
  }
`

const DELETE_TASK = gql`
  mutation DeleteTask($organizationId: ID!, $taskId: ID!) {
    deleteTask(organizationId: $organizationId, taskId: $taskId)
  }
`


const UPDATE_TASK = gql`
  mutation UpdateTask($input: UpdateTaskInput!) {
    updateTask(input: $input) {
      id
      title
      description
      priority
      assigneeId
      dueDate
      updatedAt
    }
  }
`


const TASK_COMMENTS = gql`
  query TaskComments($input: TaskCommentsPaginationInput!) {
    taskComments(input: $input) {
      items {
        id
        content
        createdAt
        authorId
        parentId
        deletedAt
        pinnedAt
        mentionedUserIds
        author {
          id
          name
        }
      }
      parents { id authorId parentId content createdAt deletedAt author { id name } }
      nextCursor
      hasMore
    }
  }
`

const CREATE_TASK_COMMENT = gql`
  mutation CreateTaskComment($input: CreateTaskCommentInput!) {
    createTaskComment(input: $input) {
      id
      content
      createdAt
      author {
        id
        name
      }
    }
  }
`


const DELETE_TASK_COMMENT = gql`
  mutation DeleteTaskComment($organizationId: ID!, $taskId: ID!, $commentId: ID!) {
    deleteTaskComment(organizationId: $organizationId, taskId: $taskId, commentId: $commentId)
  }
`
const PIN_TASK_COMMENT = gql`
  mutation PinTaskComment($organizationId: ID!, $taskId: ID!, $commentId: ID!, $pinned: Boolean!) {
    setTaskCommentPinned(organizationId: $organizationId, taskId: $taskId, commentId: $commentId, pinned: $pinned) { id pinnedAt }
  }
`
const REPORT_TASK_COMMENT = gql`
  mutation ReportTaskComment($organizationId: ID!, $taskId: ID!, $commentId: ID!, $reason: String!) {
    reportTaskComment(organizationId: $organizationId, taskId: $taskId, commentId: $commentId, reason: $reason)
  }
`
const TASK_COMMENT_REPORTS = gql`
  query TaskCommentReports($organizationId: ID!, $taskId: ID!) {
    taskCommentReports(organizationId: $organizationId, taskId: $taskId) {
      id commentId reporterId reason contentPreview createdAt
    }
  }
`
const PINNED_TASK_COMMENTS = gql`
  query PinnedTaskComments($organizationId: ID!, $taskId: ID!) {
    pinnedTaskComments(organizationId: $organizationId, taskId: $taskId) { id content pinnedAt deletedAt author { id name } }
  }
`
const TASK_COMMENT_MENTION_CANDIDATES = gql`
  query TaskCommentMentionCandidates($organizationId: ID!, $taskId: ID!) {
    taskCommentMentionCandidates(organizationId: $organizationId, taskId: $taskId) { id name }
  }
`

const SEARCH_DESTINATION_TASK = gql`
  query SearchDestinationTask($organizationId: ID!, $taskId: ID!) {
    task(organizationId: $organizationId, taskId: $taskId) {
      id organizationId projectId parentId title description
      status priority createdById assigneeId dueDate createdAt updatedAt
    }
  }
`

const PAGE_SIZE = 10
const BOARD_PAGE_SIZE = 50

const STATUS_LABELS: Record<TaskStatus, string> = {
  TODO: 'To do',
  IN_PROGRESS: 'In progress',
  IN_REVIEW: 'In review',
  DONE: 'Done',
}

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  URGENT: 'Urgent',
}

const STATUS_STYLES: Record<TaskStatus, string> = {
  TODO: 'border-zinc-500/20 bg-zinc-500/10 text-zinc-400',
  IN_PROGRESS:
    'border-teal-500/20 bg-teal-500/10 text-teal-400 shadow-[0_0_10px_rgba(20,184,166,0.1)]',
  IN_REVIEW: 'border-amber-500/20 bg-amber-500/10 text-amber-400',
  DONE:
    'border-emerald-500/20 bg-emerald-500/10 text-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.1)]',
}

const PRIORITY_STYLES: Record<TaskPriority, string> = {
  LOW: 'text-zinc-400',
  MEDIUM: 'text-sky-400',
  HIGH: 'text-amber-400',
  URGENT: 'text-rose-400',
}

const NEXT_STATUSES: Record<TaskStatus, TaskStatus[]> = {
  TODO: ['IN_PROGRESS'],
  IN_PROGRESS: ['IN_REVIEW'],
  IN_REVIEW: ['IN_PROGRESS', 'DONE'],
  DONE: [],
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return 'Something went wrong. Please try again.'
}

function formatDate(value: string | null): string {
  if (!value) return 'No due date'

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return 'Date unavailable'

  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date)
}

function isOverdue(task: Task): boolean {
  if (!task.dueDate || task.status === 'DONE') return false

  const dueDate = new Date(task.dueDate)
  const today = new Date()

  today.setHours(0, 0, 0, 0)
  dueDate.setHours(0, 0, 0, 0)

  return dueDate < today
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}) {
  return (
    <label className="flex min-w-0 flex-col gap-2">
      <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
        {label}
      </span>

      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full appearance-none rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 px-4 text-[13px] font-medium tracking-wide text-zinc-200 shadow-sm outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20"
      >
        {children}
      </select>
    </label>
  )
}

function TaskModal({
  onClose,
  onCreate,
  saving,
  error,
  members,
  assigneesLoading,
  assigneesError,
}: {
  onClose: () => void
  onCreate: (input: {
    title: string
    description: string
    priority: TaskPriority
    dueDate: string
    assigneeId?: string | null
  }) => Promise<void>
  saving: boolean
  error: string
  members: OrganizationMember[]
  assigneesLoading: boolean
  assigneesError: boolean
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<TaskPriority>('MEDIUM')
  const [dueDate, setDueDate] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [validationError, setValidationError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()

    const cleanTitle = title.trim()
    const cleanDescription = description.trim()

    const nextErrors: Record<string, string> = {}

    const titleResult = validateRequiredText(cleanTitle, 'Task title', 200)
    const descriptionResult = validateOptionalText(cleanDescription, 'Task description', 5000)
    if (!titleResult.valid) nextErrors.title = titleResult.message
    if (!descriptionResult.valid) nextErrors.description = descriptionResult.message

    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    setValidationError('')

    await onCreate({
      title: cleanTitle,
      description: cleanDescription,
      priority,
      dueDate,
      assigneeId: assigneeId || null,
    })
  }

  return (
    <div data-tf-modal-overlay="true"
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md"
      data-tf-mobile-overlay="true"
      onMouseDown={(event) => {
        if (!isMobileViewport() && event.target === event.currentTarget && !saving) onClose()
      }}
      onClick={event => {
        if (isMobileViewport() && event.target === event.currentTarget && !saving &&
            canDismissMobile(Boolean(title || description || dueDate || assigneeId || priority !== 'MEDIUM'))) onClose()
      }}
    >
      <section data-tf-task-form-dialog="true" data-tf-modal="task"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-task-title"
        className="my-auto w-full max-w-xl overflow-hidden rounded-3xl border border-white/[0.08] bg-[#0a0a0a] p-1 shadow-2xl"
      >
        <div className="emerald-bg absolute inset-0" />
        <div className="camo-grid-dense absolute inset-0" />

        <div className="relative rounded-[22px] bg-gradient-to-b from-white/[0.02] to-transparent">
          <div className="flex items-start justify-between border-b border-white/[0.06] px-7 py-6">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-400">
                Task management
              </p>

              <h2
                id="create-task-title"
                className="mt-2 text-[22px] font-medium tracking-tight text-white"
              >
                Create a task
              </h2>

              <p className="mt-1.5 text-[13.5px] font-light text-zinc-400">
                Add a task to the selected project.
              </p>
            </div>

            <button data-tf-mobile-close-icon="true" data-tf-close-icon="true" data-tf-close="true"
              type="button"
              onClick={onClose}
              disabled={saving}
              aria-label="Close create task dialog"
              className="rounded-lg p-2 text-zinc-500 transition hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              <svg
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5 p-7">
            <div>
              <label
                htmlFor="task-title"
                className="mb-2.5 block text-[11px] font-semibold uppercase tracking-[0.15em] text-zinc-400"
              >
                Task title <span className="text-rose-500">*</span>
              </label>

              <input
                id="task-title"
                autoFocus
                required
                maxLength={200}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value)
                  setFieldErrors((old) => ({ ...old, title: '' }))
                }}
                placeholder="e.g. Build the authentication flow"
                aria-invalid={Boolean(fieldErrors.title)}
                aria-describedby={fieldErrors.title ? 'task-title-error' : undefined}
                className={`w-full rounded-xl border ${fieldErrors.title ? 'border-rose-500 focus:border-rose-500' : 'border-white/10'} bg-[#0a0a0a]/50 px-5 py-3 text-[14px] text-zinc-200 placeholder:text-zinc-600 outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20`}
              />
              {fieldErrors.title && <p id="task-title-error" role="alert" className="mt-2 text-xs text-rose-400">{fieldErrors.title}</p>}
            </div>

            <div>
              <label
                htmlFor="task-description"
                className="mb-2.5 block text-[11px] font-semibold uppercase tracking-[0.15em] text-zinc-400"
              >
                Description <span className="text-zinc-600">(optional)</span>
              </label>

              <textarea
                id="task-description"
                rows={4}
                maxLength={5000}
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value)
                  setFieldErrors((old) => ({ ...old, description: '' }))
                }}
                placeholder="Add context, requirements, or acceptance criteria..."
                aria-invalid={Boolean(fieldErrors.description)}
                aria-describedby={fieldErrors.description ? 'task-description-error' : undefined}
                className={`w-full resize-y rounded-2xl border ${fieldErrors.description ? 'border-rose-500 focus:border-rose-500' : 'border-white/10'} bg-[#0a0a0a]/50 px-5 py-4 text-[14px] leading-relaxed text-zinc-200 placeholder:text-zinc-600 outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20`}
              />
              {fieldErrors.description && <p id="task-description-error" role="alert" className="mt-2 text-xs text-rose-400">{fieldErrors.description}</p>}

              <p className="mt-2 pr-3 text-right text-[11px] font-medium tracking-wide text-zinc-600">
                {description.length}/5000
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label="Priority"
                value={priority}
                onChange={(value) => setPriority(value as TaskPriority)}
              >
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                  <option
                    key={value}
                    value={value}
                    className="bg-zinc-900"
                  >
                    {label}
                  </option>
                ))}
              </Select>

              <label className="flex min-w-0 flex-col gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  Due date
                </span>

                <input
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  className="h-11 w-full appearance-none rounded-xl border border-white/10 bg-[#0a0a0a]/50 px-4 text-[13px] font-medium text-zinc-200 shadow-sm outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20"
                />
              </label>
            </div>

            <div>
              <label
                htmlFor="task-assignee"
                className="mb-2.5 block text-[11px] font-semibold uppercase tracking-[0.15em] text-zinc-400"
              >
                Assignee <span className="text-zinc-600">(optional)</span>
              </label>
              <select
                id="task-assignee"
                value={assigneeId}
                onChange={(event) => setAssigneeId(event.target.value)}
                disabled={assigneesLoading || assigneesError}
                className="h-11 w-full appearance-none rounded-xl border border-white/10 bg-[#0a0a0a]/50 px-4 text-[13px] font-medium text-zinc-200 outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20"
              >
                <option value="" className="bg-zinc-900">Unassigned</option>
                {members.map((m) => (
                  <option key={m.user.id} value={m.user.id} className="bg-zinc-900">
                    {m.user.name} ({m.role})
                  </option>
                ))}
              </select>
              {assigneesLoading && <p role="status" className="mt-2 text-xs text-zinc-500">Loading eligible project members…</p>}
              {assigneesError && <p role="alert" className="mt-2 text-xs text-rose-300">Could not load project team. You can create an unassigned task.</p>}
              {!assigneesLoading && !assigneesError && members.length === 0 && <p className="mt-2 text-xs text-zinc-500">Add eligible members in Project Team before assigning tasks.</p>}
            </div>

            {(validationError || error) && (
              <p
                role="alert"
                className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-[13.5px] font-light text-rose-200"
              >
                {validationError || error}
              </p>
            )}

            <div className="flex flex-col-reverse gap-3 border-t border-white/[0.06] pt-6 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="rounded-xl border border-white/10 bg-white/5 px-6 py-2.5 text-[13.5px] font-medium tracking-wide text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
              >
                Cancel
              </button>

              <button
                type="submit"
                disabled={saving}
                className="group relative inline-flex items-center justify-center gap-2 overflow-hidden rounded-xl border border-white/30 bg-gradient-to-b from-white to-zinc-100 px-6 py-2.5 text-[13.5px] font-medium tracking-wide text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,1),0_2px_4px_rgba(0,0,0,0.1)] transition-all  hover:from-white hover:to-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,1),0_4px_8px_rgba(0,0,0,0.15)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="relative z-10">
                  {saving ? 'Creating task…' : 'Create task'}
                </span>

                <div className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/40 to-transparent " />
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  )
}


function TaskEditModal({
  task,
  organizationId,
  onClose,
  onSaved,
  members,
  canAssign,
}: {
  task: Task
  organizationId: string
  onClose: () => void
  onSaved: () => void
  members: OrganizationMember[]
  canAssign: boolean
}) {
  const [title, setTitle] = useState(task.title)
  const [description, setDescription] = useState(task.description ?? '')
  const [priority, setPriority] = useState<TaskPriority>(task.priority)
  const [dueDate, setDueDate] = useState(
    task.dueDate ? task.dueDate.slice(0, 10) : '',
  )
  const [assigneeId, setAssigneeId] = useState(task.assigneeId ?? '')
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [updateTask, state] = useMutation(UPDATE_TASK)

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')

    const nextErrors: Record<string, string> = {}
    const titleResult = validateRequiredText(title, 'Task title', 200)
    const descriptionResult = validateOptionalText(description, 'Task description', 5000)
    if (!titleResult.valid) nextErrors.title = titleResult.message
    if (!descriptionResult.valid) nextErrors.description = descriptionResult.message

    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    try {
      await updateTask({
        variables: {
          input: {
            organizationId,
            taskId: task.id,
            title: title.trim(),
            description: description.trim() || null,
            priority,
            dueDate: dueDate
              ? new Date(`${dueDate}T12:00:00`).toISOString()
              : null,
            assigneeId: assigneeId || null,
          },
        },
      })
      onSaved()
      onClose()
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  const inputClass =
    'w-full rounded-xl border border-white/10 bg-[#080808] px-4 py-3 text-sm text-zinc-200 outline-none transition focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/10'

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/80 p-4 backdrop-blur-sm"
      role="presentation"
      data-tf-mobile-overlay="true"
      onMouseDown={(event) => {
        if (!isMobileViewport() && event.target === event.currentTarget && !state.loading) onClose()
      }}
      onClick={event => {
        if (isMobileViewport() && event.target === event.currentTarget && !state.loading &&
            canDismissMobile(title !== task.title || description !== (task.description ?? '') || priority !== task.priority ||
              dueDate !== (task.dueDate?.slice(0, 10) ?? '') || assigneeId !== (task.assigneeId ?? ''))) onClose()
      }}
    >
      <form data-tf-modal="edit-task" data-tf-task-form-dialog="true" role="dialog" aria-modal="true" aria-labelledby="edit-task-heading"
        onSubmit={(event) => void save(event)}
        className="my-8 w-full max-w-xl rounded-3xl border border-white/10 bg-[#101012] p-6 shadow-2xl sm:p-8"
      >
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-400">
              Task management
            </p>
            <h2 id="edit-task-heading" className="mt-2 text-2xl font-light text-white">Edit task</h2>
          </div>
          <button
          data-tf-mobile-close-icon="true" data-tf-close="true"
          type="button"
          onClick={onClose}
          disabled={state.loading}
          aria-label="Close edit task"
          title="Close"
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-white/10 text-zinc-400 transition-colors hover:bg-white/5 hover:text-white disabled:opacity-40"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
        </div>

        <div className="space-y-5">
          <label className="block space-y-2">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Title
            </span>
            <input
              autoFocus
              maxLength={200}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value)
                setFieldErrors((old) => ({ ...old, title: '' }))
              }}
              aria-invalid={Boolean(fieldErrors.title)}
              aria-describedby={fieldErrors.title ? 'edit-task-title-error' : undefined}
              className={`${inputClass} ${fieldErrors.title ? 'border-rose-500 focus:border-rose-500' : ''}`}
              required
            />
            {fieldErrors.title && (
              <p id="edit-task-title-error" role="alert" className="text-xs text-rose-400">
                {fieldErrors.title}
              </p>
            )}
          </label>

          <label className="block space-y-2">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Description
            </span>
            <textarea
              rows={4}
              maxLength={5000}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value)
                setFieldErrors((old) => ({ ...old, description: '' }))
              }}
              aria-invalid={Boolean(fieldErrors.description)}
              aria-describedby={fieldErrors.description ? 'edit-task-description-error' : undefined}
              className={`${inputClass} ${fieldErrors.description ? 'border-rose-500 focus:border-rose-500' : ''}`}
            />
            {fieldErrors.description && (
              <p id="edit-task-description-error" role="alert" className="text-xs text-rose-400">
                {fieldErrors.description}
              </p>
            )}
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-2">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Priority
              </span>
              <select
                value={priority}
                onChange={(event) =>
                  setPriority(event.target.value as TaskPriority)
                }
                className={inputClass}
              >
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-2">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Due date
              </span>
              <input
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
                className={inputClass}
              />
            </label>
          </div>

          {canAssign && (
            <label className="block space-y-2">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Assignee
              </span>
              <select
                value={assigneeId}
                onChange={(event) => setAssigneeId(event.target.value)}
                className={inputClass}
              >
                <option value="" className="bg-zinc-900">Unassigned</option>
                {members.map((m) => (
                  <option key={m.user.id} value={m.user.id} className="bg-zinc-900">
                    {m.user.name} ({m.role})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-300">
            {error}
          </p>
        )}

        <div className="mt-7 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={state.loading}
            className="rounded-xl border border-white/10 px-5 py-3 text-sm text-zinc-300 hover:bg-white/5 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={state.loading}
            className="rounded-xl bg-gradient-to-b from-white to-zinc-200 px-5 py-3 text-sm font-semibold text-zinc-900 transition hover:from-white hover:to-white disabled:opacity-50"
          >
            {state.loading ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </div>
  )
}



export function TaskCommentsPanel({
  task,
  organizationId,
  onClose,
  avatarDirectory,
  role,
  embedded = false,
}: {
  task: Task
  organizationId: string
  onClose: () => void
  avatarDirectory: AvatarDirectory
  role?: OrganizationRole
  embedded?: boolean
}) {
  const { user } = useAuth()
  const attachmentSession = useAttachmentSession()
  const attachmentScope: Scope = { organizationId, projectId: task.projectId, kind: 'TASK', taskId: task.id }
  const attachments = useDiscussionAttachments(attachmentScope, user?.id ?? '')
  const [sendingAttachments, setSendingAttachments] = useState(false)
  const isModerator = role === 'ADMIN' || role === 'MANAGER'
  const [content, setContent] = useState('')
  const [editorCursor, setEditorCursor] = useState(0)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const didInitialScroll = useRef(false)
  const submissionInFlight = useRef(false)
  const linkRange = useRef({ start: 0, end: 0 })
  const [previewMode, setPreviewMode] = useState(false)
  const [linkEditorOpen, setLinkEditorOpen] = useState(false)
  const [linkDraftText, setLinkDraftText] = useState('link text')
  const [linkDraftUrl, setLinkDraftUrl] = useState('https://')
  const [error, setError] = useState('')
  const [replyTo, setReplyTo] = useState<TaskComment | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [reportsOpen, setReportsOpen] = useState(false)
  const [mentioned, setMentioned] = useState<{ id: string; name: string }[]>([])
  const [deleteComment, deleteState] = useMutation(DELETE_TASK_COMMENT)
  const [pinComment, pinState] = useMutation(PIN_TASK_COMMENT)
  const [reportComment, reportState] = useMutation(REPORT_TASK_COMMENT)
  const { data: reportsData, refetch: refetchReports } = useQuery<{ taskCommentReports: {
    id: string; commentId: string; reporterId: string; reason: string; contentPreview: string; createdAt: string
  }[] }>(TASK_COMMENT_REPORTS, {
    variables: { organizationId, taskId: task.id }, skip: !isModerator, fetchPolicy: 'cache-and-network',
  })
  const { data: pinnedData, refetch: refetchPins } = useQuery<{ pinnedTaskComments: TaskComment[] }>(PINNED_TASK_COMMENTS, {
    variables: { organizationId, taskId: task.id }, fetchPolicy: 'cache-and-network',
  })
  const { data: mentionData } = useQuery<{ taskCommentMentionCandidates: { id: string; name: string }[] }>(TASK_COMMENT_MENTION_CANDIDATES, {
    variables: { organizationId, taskId: task.id }, fetchPolicy: 'cache-and-network',
  })
  const [createComment, createState] = useMutation(CREATE_TASK_COMMENT)

  const { data, loading, error: queryError, fetchMore, refetch } = useQuery<TaskCommentsData>(TASK_COMMENTS, {
    variables: {
      input: {
        organizationId,
        taskId: task.id,
        first: 10,
      },
    },
    fetchPolicy: 'cache-and-network',
  })

  const page = data?.taskComments
  const comments = page?.items ?? []
  const commentFiles = useDiscussionFileList(attachmentScope, comments.filter(comment => !comment.deletedAt).map(comment => comment.id))
  // Authorized, redacted root previews supplied by TaskComments pagination.
  const rootById = new Map<string, TaskComment>(
    [...(page?.parents ?? []), ...comments].map((comment) => [comment.id, comment]),
  )
  const commentTargets = mentionData?.taskCommentMentionCandidates ?? []
  const cursor = Math.min(editorCursor, content.length)
  const mentionFragment = taskCommentMentionFragment(content, cursor)
  const mentionOptions = mentionFragment
    ? commentTargets.filter((person) => person.name.toLowerCase().includes(mentionFragment.search.toLowerCase())).slice(0, 6)
    : []

  function chooseMention(person: { id: string; name: string }) {
    const input = editorRef.current
    if (!input) return
    const pos = input.selectionStart
    const match = taskCommentMentionFragment(content, pos)
    if (!match) return
    const prefix = match.leadingSpace ? ' ' : ''
    const start = match.start
    const addition = `${prefix}@${person.name} `
    const next = content.slice(0, start) + addition + content.slice(pos)
    if (next.length > 5000) return
    setContent(next)
    setEditorCursor(start + addition.length)
    setMentioned((list) => [...list.filter((item) => item.id !== person.id), person])
    window.requestAnimationFrame(() => {
      input.focus(); input.setSelectionRange(start + addition.length, start + addition.length)
    })
  }
  function beginThreadReply(comment: TaskComment) {
    if (submissionInFlight.current) return
    const rootId = comment.parentId ?? comment.id
    const root = rootById.get(rootId)
    if (!root) {
      setError('Original message is unavailable. Refresh or load older comments.')
      return
    }
    if (root.deletedAt) {
      setError('Cannot reply to a removed message.')
      return
    }
    // One-level threads: a reply to a reply continues the original thread.
    setReplyTo(root)
    setError('')
    editorRef.current?.focus()
  }

  function jumpToThreadRoot(id: string) {
    document.getElementById(`tf-task-comment-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }


  async function performAction(comment: TaskComment, action: 'delete' | 'pin' | 'report') {
    setMenuFor(null)
    try {
      const variables = { organizationId, taskId: task.id, commentId: comment.id }
      if (action === 'delete') {
        if (!window.confirm('Remove this comment? A moderation record will be kept.')) return
        await deleteComment({ variables })
      } else if (action === 'pin') {
        await pinComment({ variables: { ...variables, pinned: !comment.pinnedAt } })
      } else {
        const reason = window.prompt('Why are you reporting this comment? (5–500 characters)')
        if (reason === null) return
        if (reason.trim().length < 5 || reason.trim().length > 500) {
          setError('A report reason must be 5–500 characters.'); return
        }
        await reportComment({ variables: { ...variables, reason: reason.trim() } })
        setError('Report submitted for moderation.')
      }
      if (action !== 'report') { await refetch(); await refetchPins(); if (isModerator) await refetchReports() }
    } catch (cause) { setError(getErrorMessage(cause)) }
  }

  useEffect(() => {
    if (!menuFor) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element)?.closest?.('[data-tf-comment-actions]')) setMenuFor(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuFor(null)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [menuFor])

  useEffect(() => {
    if (!page || didInitialScroll.current) return
    didInitialScroll.current = true
    const raf = window.requestAnimationFrame(() => {
      const list = historyRef.current
      if (list) list.scrollTo({ top: list.scrollHeight, behavior: 'auto' })
    })
    return () => window.cancelAnimationFrame(raf)
  }, [page])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (createState.loading || attachments.busy || submissionInFlight.current) return
    const trimmed = content.trim()
    const contentResult = validateRequiredText(trimmed, 'Comment', 5000, true)
    if (!contentResult.valid && (trimmed.length > 0 || !attachments.files.length)) {
      setError(contentResult.message)
      return
    }

    setError('')
    submissionInFlight.current = true
    try {
      if (attachments.files.length) setSendingAttachments(true)
      const attachmentIds = attachments.files.length ? await attachments.prepare() : []
      if (attachmentIds.length) assertAttachmentSession(attachmentSession)
      await createComment({
        variables: {
          input: {
            organizationId,
            taskId: task.id,
            content: trimmed,
            ...(attachmentIds.length ? { attachmentIds } : {}),
            ...(replyTo ? { parentId: replyTo.id } : {}),
            mentionedUserIds: mentioned.filter((person) => trimmed.includes(`@${person.name}`)).map((person) => person.id),
          },
        },
      })
      attachments.clear()
      setContent('')
      setEditorCursor(0)
      setReplyTo(null)
      setMentioned([])
      setPreviewMode(false)
      setLinkEditorOpen(false)
      try {
        await refetch()
        // Wait for React to paint the updated query result before scrolling.
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
          const list = historyRef.current
          if (list) list.scrollTo({
            top: list.scrollHeight,
            behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          })
        }))
      } catch {
        // Mutation succeeded; never encourage a duplicate submission.
        setError('Comment saved, but discussion refresh failed. Use Refresh comments to reload.')
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      submissionInFlight.current = false
      setSendingAttachments(false)
    }
  }



  function openLinkEditor() {
    const input = editorRef.current
    if (!input) return
    const start = input.selectionStart
    const end = input.selectionEnd
    linkRange.current = { start, end }
    setLinkDraftText(content.slice(start, end) || 'link text')
    setLinkDraftUrl('https://')
    setError('')
    setLinkEditorOpen(true)
  }

  function applyLink() {
    const label = linkDraftText.trim()
      .replaceAll('[', '')
      .replaceAll(']', '')
      .replace(/[\r\n]/g, '')
    const rawUrl = linkDraftUrl.trim()
    if (!label || /[)\s]/.test(rawUrl)) {
      setError('Enter link text and a valid HTTPS URL.')
      return
    }
    let url: URL
    try {
      url = new URL(rawUrl)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Invalid scheme')
    } catch {
      setError('Only valid HTTP or HTTPS links are supported.')
      return
    }
    const { start, end } = linkRange.current
    const insert = `[${label}](${url.href})`
    const updated = content.slice(0, start) + insert + content.slice(end)
    if (updated.length > 5000) {
      setError('A comment cannot exceed 5000 characters.')
      return
    }
    setContent(updated)
    setEditorCursor(start + insert.length)
    setError('')
    setLinkEditorOpen(false)
    window.requestAnimationFrame(() => {
      editorRef.current?.focus()
      editorRef.current?.setSelectionRange(start + insert.length, start + insert.length)
    })
  }

  function insertFormatting(before: string, after: string, placeholder: string) {
    const input = editorRef.current
    if (!input) return
    const start = input.selectionStart
    const end = input.selectionEnd
    const selected = content.slice(start, end) || placeholder
    const result = content.slice(0, start) + before + selected + after + content.slice(end)
    if (result.length > 5000) return
    setContent(result)
    setEditorCursor(start + before.length + selected.length)
    window.requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(start + before.length, start + before.length + selected.length)
    })
  }

  useEffect(() => {
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || createState.loading) return
      if (embedded && !linkEditorOpen && !menuFor) return
      if (linkEditorOpen) {
        setLinkEditorOpen(false)
      } else if (menuFor) {
        setMenuFor(null)
      } else {
        onClose()
      }
    }
    document.addEventListener('keydown', dismissOnEscape)
    return () => document.removeEventListener('keydown', dismissOnEscape)
  }, [createState.loading, linkEditorOpen, menuFor, onClose, embedded])

  return (
    <div data-tf-modal-overlay="true" data-tf-mobile-overlay={embedded ? undefined : "true"} className={embedded ? 'tf-discussion-embedded-frame' : 'fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/80 p-4 backdrop-blur-sm'}
      onPointerDown={(event) => {
        // Only pointer presses directly on the backdrop dismiss the dialog.
        if (!isMobileViewport() && !embedded && event.target === event.currentTarget && !createState.loading) onClose()
      }}
      onClick={event => {
        if (isMobileViewport() && !embedded && event.target === event.currentTarget && !createState.loading &&
            !submissionInFlight.current && !deleteState.loading && !pinState.loading && !reportState.loading &&
            canDismissMobile(Boolean(content || linkEditorOpen || replyTo))) onClose()
      }}
    >
      <section
        data-tf-modal="comments"
        data-tf-comments-dialog="true"
        data-tf-discussion-embedded={embedded ? "true" : undefined}
        className="tf-thread-dialog"
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : true}
        aria-labelledby="tf-thread-title"
      >
        <header className="tf-thread-header">
          <span className="tf-thread-header-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="27" height="27" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 11.5a7.7 7.7 0 0 1-8 7.5c-1.35 0-2.5-.22-3.6-.75L4 20l1.1-4A7.6 7.6 0 0 1 4 11.5 7.75 7.75 0 0 1 12 4a7.75 7.75 0 0 1 8 7.5Z" />
              <path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01" strokeWidth="2.3" />
            </svg>
          </span>
          <div className="tf-thread-header-copy">
            <p className="tf-thread-eyebrow">Discussion</p>
            <h2 id="tf-thread-title">{task.title}</h2>
            <p className="tf-thread-subtitle">
              {comments.length}{page?.hasMore ? '+' : ''} {comments.length === 1 && !page?.hasMore ? 'comment' : 'comments'}
              <span aria-hidden="true"> · </span> Team conversation
            </p>
          </div>
          <div className="tf-thread-header-actions">
            {isModerator && <button type="button" className="tf-collab-reports-toggle" aria-expanded={reportsOpen}
              onClick={() => setReportsOpen((open) => !open)}>Reports ({reportsData?.taskCommentReports.length ?? 0})</button>}
            <button type="button" className="tf-thread-icon-button" onClick={() => void refetch().catch((cause) => setError(getErrorMessage(cause)))} aria-label="Refresh comments" title="Refresh comments">
              <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.2 9a7 7 0 0 1 12-2l1.8 2M4 15l1.8 2a7 7 0 0 0 12-2" />
              </svg>
            </button>
          </div>
        </header>

        <div data-tf-comments-list="true" ref={historyRef} className="tf-thread-history" aria-live="polite" aria-relevant="additions">
          {loading && !page && <p role="status" className="tf-thread-note">Loading conversation…</p>}
          {queryError && <p role="alert" className="tf-thread-error">{getErrorMessage(queryError)}</p>}

          {!loading && comments.length === 0 && !queryError && (
            <div className="tf-thread-empty">
              <span className="tf-thread-empty-icon" aria-hidden="true">✦</span>
              <p className="font-medium">Start the conversation</p>
              <p>Share the first update with your team.</p>
            </div>
          )}
          {reportsOpen && isModerator && <section className="tf-collab-reports" aria-label="Reported comments">
            <h3>Reported comments</h3>
            {!(reportsData?.taskCommentReports.length) && <p>No open reports for this task.</p>}
            {reportsData?.taskCommentReports.map((report) => <article key={report.id}>
              <p className="tf-collab-report-preview">{report.contentPreview}</p>
              <p><strong>Reason:</strong> {report.reason}</p>
              <button type="button" onClick={async () => {
                if (!window.confirm('Remove the reported comment?')) return
                try {
                  await deleteComment({ variables: { organizationId, taskId: task.id, commentId: report.commentId } })
                  await Promise.all([refetch(), refetchReports(), refetchPins()])
                } catch (cause) { setError(getErrorMessage(cause)) }
              }}>Remove reported comment</button>
            </article>)}
          </section>}
          {Boolean(pinnedData?.pinnedTaskComments.length) && (
            <div className="tf-collab-pins" aria-label="Pinned messages">
              <strong>📌 Pinned</strong>
              {pinnedData?.pinnedTaskComments.map((comment) => (
                <p key={comment.id}><span>{comment.author?.name || 'Team member'}:</span> {comment.content.slice(0, 180)}</p>
              ))}
            </div>
          )}
          {page?.hasMore && page.nextCursor && (
            <button type="button" className="tf-thread-load-more" onClick={() => void fetchMore({
              variables: { input: { organizationId, taskId: task.id, first: 10, after: page.nextCursor } },
              updateQuery: (previous: TaskCommentsData, { fetchMoreResult }: { fetchMoreResult: TaskCommentsData }) => {
                if (!fetchMoreResult) return previous
                const existing = previous?.taskComments?.items ?? []
                const existingIds = new Set(existing.map((item) => item.id))
                return { ...fetchMoreResult, taskComments: { ...fetchMoreResult.taskComments,
                  items: [...fetchMoreResult.taskComments.items.filter((item) => !existingIds.has(item.id)), ...existing],
                  parents: [...new Map([...(previous.taskComments.parents ?? []), ...(fetchMoreResult.taskComments.parents ?? [])]
                    .map((item) => [item.id, item])).values()] } }
              },
            })}>
              Load older comments
            </button>
          )}
          <ol className="tf-thread-messages">
            {comments.map((comment: TaskComment, index: number) => (
              <li key={comment.id} id={embedded ? `tf-discussion-comment-${comment.id}` : `tf-task-comment-${comment.id}`} className={`tf-thread-message ${comment.parentId ? 'tf-collab-reply' : ''}${shouldGroupAdjacentMessages(comments[index - 1], comment) ? ' tf-chat-compact-followup' : ''}`} onContextMenu={(event) => {
                event.preventDefault()
                setMenuFor(comment.id)
              }}>
                <div className="tf-thread-avatar">
                  <DirectoryAvatar
                    directory={!loading && !queryError ? avatarDirectory : undefined}
                    userId={comment.author?.id}
                    name={comment.author?.name}
                  />
                </div>
                <div className="tf-thread-message-body">
                  <div className="tf-thread-message-meta">
                    <span className="tf-thread-author">{comment.author?.name || 'Former member'}</span>
                    {embedded && !comment.deletedAt && comment.author?.id === user?.id && <span className="tf-message-own-label" aria-label="Your message">You</span>}
                    {comment.parentId && <span className="tf-collab-label">↳ In thread</span>}
                    {comment.pinnedAt && <span className="tf-collab-label">📌 Pinned</span>}
                    <time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}>
                      {formatDate(comment.createdAt)} · {new Date(comment.createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                    </time>
                  </div>
                  {comment.parentId && (() => {
                    const parent = rootById.get(comment.parentId!)
                    return <div className="tf-reply-parent-context" aria-label="Original thread message">
                      {parent ? <button type="button" className="tf-reply-parent-jump"
                        onClick={() => jumpToThreadRoot(parent.id)}
                        title="Jump to original message (if loaded)">
                        <span>↳ Reply to <strong>{parent.author?.name || 'Former member'}</strong></span>
                        <small>{parent.deletedAt ? 'Message removed' : parent.content.replace(/\s+/g, ' ').slice(0, 130)}</small>
                      </button> : <span className="tf-reply-parent-unavailable">↳ In an earlier thread · original message unavailable</span>}
                    </div>
                  })()}
                  <p className={`tf-thread-message-text ${comment.deletedAt ? 'tf-collab-removed' : ''}`}>
                    {comment.deletedAt ? 'This comment was removed by moderation.' : renderDiscussionMarkdown(comment.content)}
                  </p>
                  {!comment.deletedAt && <AttachmentList scope={attachmentScope} items={commentFiles.rows.filter(file => file.parentId === comment.id)} />}
                  {!comment.deletedAt && <div className="tf-collab-toolbar" data-tf-comment-actions>
                    <button type="button" onClick={() => { beginThreadReply(comment) }}>↩ Reply</button>
                    <button type="button" aria-label={`More actions for ${comment.author?.name || 'comment'}`} aria-expanded={menuFor === comment.id} onClick={() => setMenuFor(menuFor === comment.id ? null : comment.id)}>···</button>
                    {menuFor === comment.id && <div className="tf-collab-menu" role="menu" aria-label="Comment actions">
                      <button type="button" role="menuitem" onClick={() => { setMenuFor(null); beginThreadReply(comment) }}>↩ Reply</button>
                      {isModerator && <button type="button" role="menuitem" disabled={pinState.loading} onClick={() => void performAction(comment, 'pin')}>{comment.pinnedAt ? 'Unpin' : '📌 Pin comment'}</button>}
                      {(comment.authorId === user?.id || isModerator) && <button type="button" role="menuitem" disabled={deleteState.loading} onClick={() => void performAction(comment, 'delete')}>🗑 Remove comment</button>}
                      {comment.authorId !== user?.id && <button type="button" role="menuitem" disabled={reportState.loading} onClick={() => void performAction(comment, 'report')}>⚑ Report comment</button>}
                    </div>}
                  </div>}
                </div>
              </li>
            ))}
          </ol>

        </div>

        <form data-tf-comments-composer="true" className="tf-thread-composer" onSubmit={(event) => void submit(event)}>
          <div className="tf-thread-editor">
            {replyTo && <div className="tf-collab-reply-target">
              <span>↩ Replying in <strong>{replyTo.author?.name || 'original'}'s thread</strong>
                <small className="tf-reply-draft-preview">{replyTo.content.replace(/\s+/g, ' ').slice(0, 90)}</small>
              </span>
              <button type="button" onClick={() => setReplyTo(null)} disabled={sendingAttachments || createState.loading} aria-label="Cancel reply">×</button>
            </div>}
            <label htmlFor="tf-thread-message-input" className="sr-only">Write a comment</label>
            <textarea
              ref={editorRef}
              disabled={sendingAttachments || createState.loading}
              id="tf-thread-message-input"
              rows={1}
              maxLength={5000}
              value={content}
              onChange={(event) => {
                setContent(event.target.value)
                setEditorCursor(event.target.selectionStart)
              }}
              onSelect={(event) => setEditorCursor(event.currentTarget.selectionStart)}
              onKeyDown={(event) => {
                // Enter sends, Shift+Enter inserts a newline. Keep IME input safe.
                if (event.nativeEvent.isComposing || event.key === 'Process') return
                if (event.key === 'Enter' && event.repeat) {
                  event.preventDefault() // Holding Enter must never post repeatedly.
                  return
                }
                if (isCommentSendKey({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  altKey: event.altKey,
                  repeat: event.repeat,
                  isComposing: event.nativeEvent.isComposing,
                })) {
                  event.preventDefault()
                  if (linkEditorOpen) return
                  if (mentionOptions.length > 0) {
                    chooseMention(mentionOptions[0]) // Complete mention, don't send yet.
                    return
                  }
                  if ((content.trim() || attachments.files.length) && !attachments.busy && !createState.loading && !submissionInFlight.current) {
                    event.currentTarget.form?.requestSubmit() // Reuse validated mutation path.
                  }
                  return
                }
                if (!(event.ctrlKey || event.metaKey) || event.altKey) return
                const key = event.key.toLowerCase()
                if (key === 'b') {
                  event.preventDefault()
                  insertFormatting('**', '**', 'bold text')
                } else if (key === 'i') {
                  event.preventDefault()
                  insertFormatting('*', '*', 'italic text')
                } else if (key === 'k') {
                  event.preventDefault()
                  openLinkEditor()
                }
              }}
              placeholder="Write a comment…"
              aria-label="Write a comment"
              className={previewMode ? 'tf-thread-editor-hidden' : undefined}
            />
            {mentionOptions.length > 0 && !previewMode && <div className="tf-collab-mentions" role="listbox" aria-label="Mention a project member">
              {mentionOptions.map((person) => <button type="button" role="option" aria-selected="false" key={person.id} onClick={() => chooseMention(person)}>@{person.name}</button>)}
            </div>}
            {previewMode && (
              <div className="tf-thread-preview" role="region" aria-label="Formatted comment preview">
                <p className="tf-thread-preview-caption">PREVIEW</p>
                <p className="tf-thread-message-text">
                  {content.trim() ? renderDiscussionMarkdown(content) : 'Write a comment to see its formatting.'}
                </p>
              </div>
            )}
            {linkEditorOpen && (
              <div className="tf-thread-link-editor" role="group" aria-label="Insert a link">
                <label>Display text
                  <input value={linkDraftText} maxLength={160} onChange={(event) => setLinkDraftText(event.target.value)} />
                </label>
                <label>HTTPS link
                  <input type="url" inputMode="url" value={linkDraftUrl} onChange={(event) => setLinkDraftUrl(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyLink() } }} />
                </label>
                <div className="tf-thread-link-actions">
                  <button type="button" onClick={() => setLinkEditorOpen(false)}>Cancel</button>
                  <button type="button" className="tf-thread-link-insert" onClick={applyLink}>Insert link</button>
                </div>
              </div>
            )}
            {(error || createState.error) && (
              <p role="alert" className="tf-thread-error tf-thread-composer-error">
                {error || getErrorMessage(createState.error)}
              </p>
            )}
            <AttachmentComposer draft={attachments} disabled={createState.loading || (sendingAttachments && !attachments.busy)} />
            <div className="tf-thread-editor-footer">
              <div className="tf-thread-format-tools" role="group" aria-label="Text formatting">
                <button type="button" title="Bold" aria-label="Bold" disabled={previewMode || sendingAttachments || createState.loading} onClick={() => insertFormatting('**', '**', 'bold text')}><strong>B</strong></button>
                <button type="button" title="Italic" aria-label="Italic" disabled={previewMode || sendingAttachments || createState.loading} onClick={() => insertFormatting('*', '*', 'italic text')}><em>I</em></button>
                <button type="button" title="Inline code" aria-label="Inline code" disabled={previewMode || sendingAttachments || createState.loading} onClick={() => insertFormatting('`', '`', 'code')}><code>&lt;/&gt;</code></button>
                <button type="button" title="Insert link" aria-label="Insert link" disabled={previewMode || sendingAttachments || createState.loading} onClick={openLinkEditor}>
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M10 13a5 5 0 0 0 7.1 0l2-2A5 5 0 0 0 12 3.9l-1.4 1.4"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20.1l1.4-1.4"/></svg>
                </button>
                <button type="button" title="Bullet item" aria-label="Bullet item" disabled={previewMode || sendingAttachments || createState.loading} onClick={() => insertFormatting('• ', '', 'List item')}>☷</button>
                <button type="button" title="Mention a member" aria-label="Mention a member" disabled={previewMode || sendingAttachments || createState.loading} onClick={() => insertFormatting('@', '', '')}>@</button>
                <button type="button" className="tf-thread-preview-toggle" aria-label={previewMode ? 'Edit comment' : 'Preview comment'} aria-pressed={previewMode} title="Preview formatting"
                  onClick={() => setPreviewMode((current) => !current)}>{previewMode ? 'Edit' : 'Preview'}</button>
              </div>
              <div className="tf-thread-submit-controls">
                <span className="tf-thread-tip">Enter to send · Shift+Enter for new line</span>
                <button type="submit" className="tf-thread-submit" aria-label={createState.loading ? 'Posting comment' : 'Post comment'} disabled={(!content.trim() && !attachments.files.length) || attachments.busy || sendingAttachments || createState.loading}>
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m22 2-7 20-4-9-9-4 20-7Z"/><path d="M22 2 11 13"/></svg>
                  <span className="tf-thread-submit-label">{createState.loading ? 'Posting…' : 'Post comment'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      </section>
    </div>
  )
}

export default function Tasks({
  searchTarget,
}: { searchTarget?: SearchTarget } = {}) {
  const { user } = useAuth()
  const [organizationId, setOrganizationId] =
    useState(searchTarget?.organizationId ?? '')
  const [focusedId, setFocusedId] =
    useState(searchTarget?.id ?? '')
  const [projectId, setProjectId] =
    useState(searchTarget?.projectId ?? '')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const [taskView, setTaskView] = useState<'list' | 'board'>('list')
  const pageSize = taskView === 'board' ? BOARD_PAGE_SIZE : PAGE_SIZE
  const [statusBusy, setStatusBusy] = useState(false)
  const statusInFlight = useRef(false)
  const statusEpoch = useRef(0)
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [editingTask, setEditingTask] = useState<Task | null>(null)
  const [commentsTask, setCommentsTask] = useState<Task | null>(null)
  const [detailsTask, setDetailsTask] = useState<Task | null>(null)
  const [mutationError, setMutationError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
      setOffset(0)
    }, 300)

    return () => window.clearTimeout(timer)
  }, [search])

  const {
    data: organizationsData,
    loading: organizationsLoading,
    error: organizationsError,
  } = useQuery<OrganizationsData>(MY_ORGANIZATIONS, {
    fetchPolicy: searchTarget ? 'no-cache' : 'cache-first',
  })

  const organizations = organizationsData?.myOrganizations ?? []

  const selectedOrganizationId = organizations.some(
    (organization) => organization.id === organizationId,
  )
    ? organizationId
    : focusedId ? '' : (organizations[0]?.id ?? '')

  const { data: membersData, loading: membersLoading, error: membersError } = useQuery<
    OrganizationMembersData,
    { organizationId: string }
  >(ORGANIZATION_MEMBERS, {
    variables: { organizationId: selectedOrganizationId },
    skip: !selectedOrganizationId,
    fetchPolicy: searchTarget ? 'no-cache' : 'cache-and-network',
  })

  const avatarDirectory = useAvatarDirectory(selectedOrganizationId, user?.id)

  const currentMember = (membersData?.organizationMembers ?? []).find(
    (member) => member.user.id === user?.id,
  )
  const currentRole = !membersLoading && !membersError ? currentMember?.role : undefined
  const canManageTasks = currentRole === 'ADMIN' || currentRole === 'MANAGER'

  const {
    data: projectsData,
    loading: projectsLoading,
    error: projectsError,
  } = useQuery<ProjectsData>(ORGANIZATION_PROJECTS, {
    variables: {
      organizationId: selectedOrganizationId,
      includeArchived: false,
    },
    skip: !selectedOrganizationId,
    fetchPolicy: searchTarget ? 'no-cache' : 'cache-and-network',
  })

  const projects = useMemo(
    () => (projectsData?.projects ?? []).filter((project) => project.status !== 'ARCHIVED'),
    [projectsData?.projects],
  )

  const selectedProjectId = projects.some(
    (project) => project.id === projectId,
  )
    ? projectId
    : focusedId ? '' : (projects[0]?.id ?? '')

  const {
    data: projectMembersData,
    loading: projectMembersLoading,
    error: projectMembersError,
  } = useQuery<ProjectMembersData>(TASK_PROJECT_MEMBERS, {
    variables: { organizationId: selectedOrganizationId, projectId: selectedProjectId },
    skip: !canManageTasks || !selectedProjectId,
    fetchPolicy: searchTarget ? 'no-cache' : 'cache-and-network',
  })
  const projectMemberIds = useMemo(
    () => new Set(
      projectMembersData?.projectMembers.map(member => member.userId) ?? []
    ),
    [projectMembersData?.projectMembers],
  )
  const eligibleAssignees = useMemo(
    () => !projectMembersLoading && !projectMembersError
      ? (membersData?.organizationMembers ?? []).filter(member =>
        projectMemberIds.has(member.user.id) &&
        (currentRole === 'ADMIN' || member.role === 'EMPLOYEE'))
      : [],
    [
      projectMembersLoading,
      projectMembersError,
      membersData?.organizationMembers,
      projectMemberIds,
      currentRole,
    ],
  )

  const destinationReady = Boolean(
    focusedId &&
    searchTarget &&
    currentRole &&
    !organizationsLoading &&
    !organizationsError &&
    !projectsLoading &&
    !projectsError &&
    selectedOrganizationId === searchTarget.organizationId &&
    selectedProjectId === searchTarget.projectId
  )

  const destination = useQuery<{ task: Task }>(
    SEARCH_DESTINATION_TASK,
    {
      variables: {
        organizationId: selectedOrganizationId,
        taskId: focusedId,
      },
      skip: !destinationReady,
      fetchPolicy: 'no-cache',
    },
  )

  const destinationTask = destination.data?.task

  const focusedTask =
    destinationReady &&
    !destination.loading &&
    !destination.error &&
    destinationTask &&
    destinationTask.id === focusedId &&
    destinationTask.organizationId === selectedOrganizationId &&
    destinationTask.projectId === selectedProjectId
      ? destinationTask
      : null

  const visibleDetailsTask = detailsTask ?? focusedTask

  const filters: SearchTasksVariables['filters'] = {
    sortBy: 'CREATED_AT',
    sortDirection: 'DESC',
    limit: pageSize,
    offset,
    ...(statusFilter ? { status: statusFilter as TaskStatus } : {}),
    ...(priorityFilter ? { priority: priorityFilter as TaskPriority } : {}),
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
  }

  const {
    data: tasksData,
    loading: tasksLoading,
    error: tasksError,
    refetch: refetchTasks,
  } = useQuery<SearchTasksData, SearchTasksVariables>(SEARCH_PROJECT_TASKS, {
    variables: {
      organizationId: selectedOrganizationId,
      projectId: selectedProjectId,
      filters,
    },
    skip: !selectedOrganizationId || !selectedProjectId,
    fetchPolicy: searchTarget ? 'no-cache' : 'cache-and-network',
    notifyOnNetworkStatusChange: true,
  })

  const [createTask, createState] = useMutation<
    { createTask: Task },
    CreateTaskVariables
  >(CREATE_TASK)

  const [changeTaskStatus, statusState] = useMutation<
    { changeTaskStatus: Task },
    ChangeStatusVariables
  >(CHANGE_TASK_STATUS)

  const [deleteTask, deleteState] = useMutation<
    { deleteTask: boolean },
    DeleteTaskVariables
  >(DELETE_TASK)

  const receivedPage = tasksData?.searchProjectTasks
  const page = receivedPage?.limit === pageSize &&
    receivedPage.offset === offset
    ? receivedPage
    : undefined
  const boardScope = JSON.stringify([
    user?.id,
    selectedOrganizationId,
    selectedProjectId,
    statusFilter,
    priorityFilter,
    debouncedSearch,
    offset,
    taskView,
  ])

  const [confirmedStatus, setConfirmedStatus] = useState<{
    scope: string
    page: SearchTasksData['searchProjectTasks']
    task: Task
    previousUpdatedAt: Task['updatedAt']
  } | null>(null)

  const showConfirmedStatus = Boolean(
    statusBusy &&
    currentRole &&
    !membersLoading &&
    !membersError &&
    !tasksError &&
    confirmedStatus &&
    confirmedStatus.scope === boardScope &&
    confirmedStatus.page === page &&
    (currentRole !== 'MANAGER' ||
      (!projectMembersLoading && !projectMembersError &&
        user && projectMemberIds.has(user.id)))
  )

  const tasks = useMemo(
    () => (page?.tasks ?? [])
      .filter(task =>
        task.organizationId === selectedOrganizationId &&
        task.projectId === selectedProjectId
      )
      .map(task => {
        if (
          !statusBusy ||
          !currentRole ||
          membersLoading ||
          membersError ||
          tasksError ||
          !confirmedStatus ||
          confirmedStatus.scope !== boardScope ||
          confirmedStatus.page !== page ||
          confirmedStatus.task.id !== task.id ||
          confirmedStatus.previousUpdatedAt !== task.updatedAt
        ) return task

        return { ...task, ...confirmedStatus.task }
      }),
    [
      page,
      selectedOrganizationId,
      selectedProjectId,
      confirmedStatus,
      boardScope,
      statusBusy,
      currentRole,
      membersLoading,
      membersError,
      tasksError,
    ],
  )
  const totalCount = page?.totalCount ?? 0
  const hasNextPage = page?.hasNextPage ?? false
  const pageNumber = Math.floor(offset / pageSize) + 1

  const taskCounts = useMemo(() => {
    const counts = {
      TODO: 0,
      IN_PROGRESS: 0,
      IN_REVIEW: 0,
      DONE: 0,
    }

    for (const task of tasks) {
      counts[task.status] += 1
    }

    return counts
  }, [tasks])



  useLayoutEffect(() => {
    statusEpoch.current += 1

    return () => {
      statusEpoch.current += 1
    }
  }, [boardScope])

  function canMoveTask(task: Task, status: TaskStatus): boolean {
    if (
      !user ||
      !currentRole ||
      tasksLoading ||
      tasksError ||
      task.organizationId !== selectedOrganizationId ||
      task.projectId !== selectedProjectId ||
      !NEXT_STATUSES[task.status].includes(status)
    ) return false

    if (currentRole === 'ADMIN') return true

    if (currentRole === 'MANAGER') {
      return !projectMembersLoading &&
        !projectMembersError &&
        projectMemberIds.has(user.id)
    }

    return currentRole === 'EMPLOYEE' &&
      task.assigneeId === user.id &&
      task.status !== 'IN_REVIEW'
  }

  function resetPagination() {
    setOffset(0)
  }

  async function handleCreate(input: {
    title: string
    description: string
    priority: TaskPriority
    dueDate: string
    assigneeId?: string | null
  }) {
    if (!canManageTasks || !selectedProjectId) return
    if (input.assigneeId && !eligibleAssignees.some((member) => member.user.id === input.assigneeId)) {
      setMutationError('Assignee must be an eligible member of this project.')
      return
    }
    setMutationError('')
    setNotice('')

    try {
      await createTask({
        variables: {
          input: {
            organizationId: selectedOrganizationId,
            projectId: selectedProjectId,
            title: input.title,
            description: input.description || undefined,
            priority: input.priority,
            dueDate: input.dueDate
              ? new Date(`${input.dueDate}T12:00:00`).toISOString()
              : undefined,
            assigneeId: input.assigneeId || undefined,
          },
        },
      })

      setCreateModalOpen(false)
      setNotice('Task created successfully.')
      setOffset(0)

      await refetchTasks({
        organizationId: selectedOrganizationId,
        projectId: selectedProjectId,
        filters: { ...filters, offset: 0 },
      })
    } catch (error) {
      setMutationError(getErrorMessage(error))
    }
  }

  async function handleStatusChange(task: Task, status: TaskStatus) {
    if (
      statusInFlight.current ||
      statusState.loading ||
      !canMoveTask(task, status)
    ) return

    const current = tasks.find(item => item.id === task.id)

    if (!current ||
        current.status !== task.status ||
        current.updatedAt !== task.updatedAt) return

    const epoch = statusEpoch.current

    statusInFlight.current = true
    setStatusBusy(true)
    setMutationError('')
    setNotice('')

    try {
      const result = await changeTaskStatus({
        variables: {
          input: {
            organizationId: selectedOrganizationId,
            taskId: task.id,
            status,
            expectedStatus: task.status,
          },
        },
        fetchPolicy: 'no-cache',
      })

      if (epoch !== statusEpoch.current) return

      const changed = result.data?.changeTaskStatus

      if (
        !changed ||
        changed.id !== task.id ||
        changed.organizationId !== selectedOrganizationId ||
        changed.projectId !== selectedProjectId ||
        changed.status !== status
      ) {
        throw new Error('Unable to confirm task status change.')
      }

      if (
        page &&
        !searchTarget &&
        !statusFilter &&
        !priorityFilter &&
        !debouncedSearch
      ) {
        setConfirmedStatus({
          scope: boardScope,
          page,
          task: changed,
          previousUpdatedAt: task.updatedAt,
        })
      }

      setNotice(`Task status updated to ${STATUS_LABELS[status]}.`)

      try {
        await refetchTasks()
      } catch {
        if (epoch === statusEpoch.current) {
          setMutationError(
            'Status saved, but refreshing failed. Refresh the task list.',
          )
        }
      }
    } catch (error) {
      if (epoch === statusEpoch.current) {
        setMutationError(getErrorMessage(error))
      }
    } finally {
      statusInFlight.current = false
      setConfirmedStatus(null)
      setStatusBusy(false)
    }
  }

  async function handleDeleteTask(task: Task) {
    const confirmed = window.confirm(
      `Delete "${task.title}"?\n\nThis action cannot be undone. Related comments, notifications, and reminders may also be deleted.`,
    )

    if (!confirmed) return

    setMutationError('')
    setNotice('')

    try {
      const result = await deleteTask({
        variables: {
          organizationId: selectedOrganizationId,
          taskId: task.id,
        },
      })

      if (!result.data?.deleteTask) {
        throw new Error('The task could not be deleted. Please try again.')
      }

      setNotice(`"${task.title}" was deleted successfully.`)

      const nextOffset =
        tasks.length === 1 && offset > 0
          ? Math.max(0, offset - pageSize)
          : offset

      if (nextOffset !== offset) {
        setOffset(nextOffset)
      }

      await refetchTasks({
        organizationId: selectedOrganizationId,
        projectId: selectedProjectId,
        filters: {
          ...filters,
          offset: nextOffset,
        },
      })
    } catch (error) {
      setMutationError(getErrorMessage(error))
    }
  }

  const loading = organizationsLoading || projectsLoading

  if (loading && organizations.length === 0) {
    return (
      <section className="grid min-h-[360px] place-items-center">
        <div className="text-center">
          <div className="mx-auto size-8 animate-spin rounded-full border-2 border-zinc-800 border-t-teal-500" />
          <p className="mt-4 text-[13.5px] font-light tracking-wide text-zinc-500">
            Loading your workspace…
          </p>
        </div>
      </section>
    )
  }

  const initialError = organizationsError || projectsError || membersError

  if (initialError) {
    return (
      <section className="modern-workspace-page rounded-2xl border border-rose-500/20 bg-rose-500/10 p-6">
        <h2 className="text-[15px] font-medium text-rose-200">
          Unable to load tasks workspace
        </h2>
        <p className="mt-2 text-[13.5px] leading-6 text-rose-300/70">
          {getErrorMessage(initialError)}
        </p>
      </section>
    )
  }

  if (organizations.length === 0) {
    return (
      <section className="modern-workspace-page rounded-2xl border border-zinc-800 bg-[#0a0a0a] px-6 py-16 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
        <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-400">
          Workspace
        </p>
        <h2 className="mt-3 text-xl font-light text-white">No organization yet</h2>
        <p className="mx-auto mt-2 max-w-sm text-[13.5px] font-light leading-6 text-zinc-500">
          Create or join an organization before managing tasks.
        </p>
      </section>
    )
  }

  return (
    <div data-tf-task-ui="page" className="modern-workspace-page tasks-page relative min-h-screen bg-[#09090b] text-zinc-300 selection:bg-teal-500/30">
      {/* Premium Background Elements */}
      <div className="bg-grid-pattern pointer-events-none absolute inset-0 -z-10 opacity-40" />
      <div className="pointer-events-none absolute left-1/2 top-0 -z-10 h-[600px] w-[1000px] -translate-x-1/2 animate-float rounded-[100%] bg-teal-500/[0.04] blur-[150px]" />
      <div className="bg-noise pointer-events-none absolute inset-0 -z-10 mix-blend-overlay opacity-50" />

      <div data-tf-task-ui="content" className="mx-auto max-w-[1200px] pb-16 pt-10">
        {/* Hero Section */}
        <section data-tf-task-ui="hero" className="relative overflow-hidden rounded-3xl border border-white/[0.06] bg-[#0a0a0a] p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          <div className="emerald-bg absolute inset-0" />
          <div className="camo-grid absolute inset-0" />
          <div className="absolute inset-0 bg-gradient-to-br from-teal-500/[0.05] to-transparent" />

          <div data-tf-task-finish="hero-inner" className="relative rounded-[22px] bg-gradient-to-b from-white/[0.02] to-transparent p-6 sm:p-10">
            <div className="flex flex-col justify-between gap-8 xl:flex-row xl:items-end">
              <div className="max-w-2xl">
                <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-teal-400">
                  Workspace / Task management
                </p>

                <h1 data-tf-task-ui="heading" className="mt-3 text-[42px] font-light tracking-tight text-white sm:text-[48px]">
                  Manage your tasks<span className="text-teal-400">.</span>
                </h1>

                <p className="mt-3.5 max-w-lg text-[15px] font-light leading-relaxed tracking-wide text-zinc-400">
                  Turn priorities into progress. Organize, track, and deliver work with clarity.
                </p>
              </div>

              {canManageTasks && (
              <button data-tf-task-ui="create"
                type="button"
                onClick={() => {
                  setMutationError('')
                  setNotice('')
                  setCreateModalOpen(true)
                }}
                disabled={!selectedProjectId}
                className="group relative inline-flex min-h-11 items-center justify-center gap-2 self-start overflow-hidden rounded-xl border border-white/20 bg-gradient-to-b from-white to-zinc-200 px-6 py-2.5 text-[13.5px] font-semibold tracking-wide text-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,1),0_2px_4px_rgba(0,0,0,0.1)] transition-all  hover:from-white hover:to-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,1),0_4px_8px_rgba(0,0,0,0.15)] disabled:cursor-not-allowed disabled:opacity-60 xl:self-auto"
              >
                <span className="relative z-10 flex items-center gap-2">
                  <span className="mb-0.5 text-[18px] leading-none">+</span>
                  Create task
                </span>
                <div className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/40 to-transparent " />
              </button>
              )}
            </div>

            <p className="mt-4 text-xs text-zinc-500">Status counts · displayed tasks</p>
            {/* Stats Cards */}
            <div data-tf-task-ui="stats" className="relative mt-10 grid grid-cols-2 gap-4 border-t border-white/[0.06] pt-8 sm:grid-cols-4">
              {(
                [
                  ['To do', taskCounts.TODO, 'text-zinc-300'],
                  ['In progress', taskCounts.IN_PROGRESS, 'text-teal-400'],
                  ['In review', taskCounts.IN_REVIEW, 'text-amber-400'],
                  ['Done', taskCounts.DONE, 'text-emerald-400'],
                ] as const
              ).map(([label, count, color]) => (
                <div
                  key={label}
                  className="rounded-2xl border border-white/[0.04] bg-white/[0.02] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-md"
                >
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                    {label}
                  </p>
                  <p className={`mt-3 text-[36px] font-light leading-none tracking-tight tabular-nums ${color}`}>
                    {count}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Filter Section */}
        <section data-tf-task-ui="filters" className="mt-6 grid gap-5 rounded-3xl border border-white/[0.06] bg-[#0a0a0a]/60 p-6 shadow-[0_0_50px_-12px_rgba(0,0,0,0.6)] backdrop-blur-xl sm:grid-cols-2 lg:grid-cols-4">
          <Select
            label="Organization"
            value={selectedOrganizationId}
            onChange={(value) => {
              setOrganizationId(value)
              setFocusedId('')
              setProjectId('')
              setCreateModalOpen(false)
              setEditingTask(null)
              setDetailsTask(null)
              resetPagination()
              setNotice('')
              setMutationError('')
            }}
          >
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id} className="bg-zinc-900">
                {organization.name}
              </option>
            ))}
          </Select>

          <Select
            label="Project"
            value={selectedProjectId}
            onChange={(value) => {
              setProjectId(value)
              setFocusedId('')
              setCreateModalOpen(false)
              setEditingTask(null)
              setDetailsTask(null)
              resetPagination()
              setNotice('')
              setMutationError('')
            }}
          >
            {projects.length === 0 ? (
              <option value="">No active projects</option>
            ) : (
              projects.map((project) => (
                <option key={project.id} value={project.id} className="bg-zinc-900">
                  {project.name}
                </option>
              ))
            )}
          </Select>

          <Select
            label="Status"
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value)
              resetPagination()
            }}
          >
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value} className="bg-zinc-900">
                {label}
              </option>
            ))}
          </Select>

          <Select
            label="Priority"
            value={priorityFilter}
            onChange={(value) => {
              setPriorityFilter(value)
              resetPagination()
            }}
          >
            <option value="">All priorities</option>
            {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
              <option key={value} value={value} className="bg-zinc-900">
                {label}
              </option>
            ))}
          </Select>
        </section>

        <TimelineWorkspace
          key={selectedOrganizationId + ':' + selectedProjectId}
          organizationId={selectedOrganizationId}
          projectId={selectedProjectId}
          canManage={canManageTasks}
          onSaved={async () => { await refetchTasks() }}
        >
        {/* Tasks List Section */}
        <section className="mt-10 space-y-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <h3 data-tf-task-ui="list-heading" className="text-[24px] font-light tracking-tight text-white">
                Project tasks
              </h3>
              <p className="mt-1 text-[13.5px] font-light tracking-wide text-zinc-500">
                Showing {totalCount} {totalCount === 1 ? 'task' : 'tasks'} in this project
              </p>
            </div>

            <div data-tf-task-ui="search" className="relative w-full sm:max-w-xs">
              <svg
                className="absolute left-4 top-1/2 size-4 -translate-y-1/2 text-zinc-500"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-4-4" />
              </svg>

              <input
                type="search"
                maxLength={100}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search tasks"
                placeholder="Search tasks..."
                className="h-11 w-full rounded-full border border-white/10 bg-[#0a0a0a]/50 py-2.5 pl-11 pr-4 text-[13.5px] font-light text-zinc-200 placeholder:text-zinc-600 outline-none backdrop-blur-md transition-all hover:border-white/20 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20"
              />
            </div>
          </div>

          <div data-tf-task-finish="list-navigation"
            role="group"
            aria-label="Task display mode"
            className="kanban-view-switch"
          >
            <button
              type="button"
              aria-pressed={taskView === 'list'}
              disabled={statusBusy}
              onClick={() => {
                setTaskView('list')
                resetPagination()
              }}
            >
              Task list
            </button>

            <button
              type="button"
              aria-pressed={taskView === 'board'}
              disabled={statusBusy}
              onClick={() => {
                setTaskView('board')
                resetPagination()
              }}
            >
              Kanban board
            </button>
          </div>

          {notice && (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-5 py-3.5 text-[13.5px] font-light tracking-wide text-emerald-300"
            >
              {notice}
            </div>
          )}

          {mutationError && !createModalOpen && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-5 py-3.5 text-[13.5px] font-light leading-relaxed text-rose-200"
            >
              {mutationError}
            </div>
          )}

          {focusedId && destinationReady && destination.loading && (
            <p role="status">Opening selected task…</p>
          )}

          {focusedId && destinationReady && destination.error && (
            <p role="alert">
              The selected task is no longer available or accessible.
            </p>
          )}

          {tasksError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-5 py-3.5 text-[13.5px] font-light leading-relaxed text-rose-200"
            >
              {getErrorMessage(tasksError)}
            </div>
          )}

          {!selectedProjectId ? (
            <div className="rounded-3xl border border-dashed border-white/[0.08] bg-[#0a0a0a]/50 px-6 py-24 text-center">
              <h4 className="text-[18px] font-normal text-white">
                No active project selected
              </h4>
              <p className="mx-auto mt-2 max-w-sm text-[14px] font-light leading-relaxed text-zinc-500">
                Create a project or select another organization to start managing tasks.
              </p>
            </div>
          ) : tasksLoading && (
            (taskView === 'board' && !showConfirmedStatus) || !page
          ) ? (
            <div className="grid min-h-[300px] place-items-center rounded-3xl border border-white/[0.06] bg-[#0a0a0a]/50">
              <div className="text-center">
                <div className="mx-auto size-8 animate-spin rounded-full border-2 border-zinc-800 border-t-teal-500" />
                <p className="mt-4 text-[13.5px] font-light text-zinc-500">
                  Loading tasks…
                </p>
              </div>
            </div>
          ) : taskView === 'board' ? (
            <div className="space-y-4">
              <KanbanBoard
                key={boardScope}
                tasks={
                  tasksError || (tasksLoading && !showConfirmedStatus)
                    ? []
                    : tasks
                }
                busy={statusBusy || statusState.loading || tasksLoading || Boolean(tasksError)}
                canMove={canMoveTask}
                onMove={(task, status) => {
                  void handleStatusChange(task, status)
                }}
                onOpen={setDetailsTask}
                renderAssignee={task => task.assigneeId ? <DirectoryAvatar directory={avatarDirectory} userId={task.assigneeId} name="Assigned" showName /> : null}
              />

              <div data-tf-task-finish="pagination" className="kanban-pagination">
                <p>
                  Page {pageNumber} · {tasks.length} displayed · {totalCount} matching tasks
                </p>

                <div className="flex gap-3">
                  <button
                    type="button"
                    disabled={offset === 0 || tasksLoading || statusBusy}
                    onClick={() => setOffset(value => Math.max(0, value - pageSize))}
                  >
                    Previous
                  </button>

                  <button
                    type="button"
                    disabled={!hasNextPage || tasksLoading || statusBusy}
                    onClick={() => setOffset(value => value + pageSize)}
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          ) : tasks.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-white/[0.08] bg-[#0a0a0a]/50 px-6 py-24 text-center">
              <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-white/[0.08] bg-white/[0.03] text-zinc-500">
                <svg
                  className="size-6"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                </svg>
              </div>

              <h4 className="mt-5 text-[20px] font-normal text-white">No tasks found</h4>
              <p className="mx-auto mt-2 max-w-md text-[14px] font-light leading-relaxed text-zinc-500">
                {search || statusFilter || priorityFilter
                  ? 'Try changing your search or filters.'
                  : canManageTasks
                    ? 'Create the first task for this project to get work moving.'
                    : 'No tasks have been added to this project yet.'}
              </p>

              {canManageTasks && !search && !statusFilter && !priorityFilter && (
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                  className="mt-6 inline-flex items-center gap-2 rounded-xl border border-white/20 bg-gradient-to-b from-white to-zinc-200 px-5 py-2.5 text-[13px] font-medium tracking-wide text-zinc-900 shadow-sm transition-all  hover:from-white hover:to-white"
                >
                  Create first task
                </button>
              )}
            </div>
          ) : (
            <div data-tf-task-ui="list" className="overflow-hidden rounded-3xl border border-white/[0.06] bg-[#0a0a0a]/60 shadow-[0_0_50px_-12px_rgba(0,0,0,0.6)] backdrop-blur-xl">
              <div data-tf-task-ui="list-header" className="hidden grid-cols-[minmax(0,1fr)_130px_100px_150px] gap-6 border-b border-white/[0.06] bg-white/[0.02] px-8 py-4 md:grid">
                {['Task', 'Status', 'Priority', 'Due date'].map((label) => (
                  <span
                    key={label}
                    className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-zinc-500"
                  >
                    {label}
                  </span>
                ))}
              </div>

              <div className="divide-y divide-white/[0.04]">
                {tasks.map((task) => {
                  const nextStatuses = NEXT_STATUSES[task.status].filter(status => canMoveTask(task, status))

                  return (
                    <article data-tf-task-ui="row"
                      key={task.id}
                      className="group relative grid gap-6 px-8 py-6 transition-all duration-200 hover:bg-white/[0.02] md:grid-cols-[minmax(0,1fr)_130px_100px_150px] md:items-center"
                    >
                      <div className="absolute left-0 top-1/2 h-0 w-[2.5px] -translate-y-1/2 rounded-r-full bg-teal-500 opacity-0 shadow-[0_0_12px_rgba(20,184,166,0.8)] transition-all duration-300 group-hover:h-14 group-hover:opacity-100" />

                      <div className="min-w-0">
                        <h4 className="break-words text-[15px] font-medium tracking-tight text-zinc-100 group-hover:text-white">
                          {task.title}
                        </h4>

                        {task.description && (
                          <p className="mt-2 line-clamp-2 text-[13.5px] font-light leading-relaxed text-zinc-500 group-hover:text-zinc-400">
                            {task.description}
                          </p>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                          {canManageTasks && (
                          <button
                            type="button"
                            onClick={() => setEditingTask(task)}
                            className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-teal-500/30 hover:text-teal-300"
                          >
                            Edit
                          </button>
                          )}
                          <a
                            href={`/discussions?${new URLSearchParams({
                              organizationId: task.organizationId,
                              projectId: task.projectId,
                              taskId: task.id,
                            }).toString()}`}
                            className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-teal-500/30 hover:text-teal-300"
                          >
                            Comments
                          </a>
                          <button
                            type="button"
                            onClick={() => setDetailsTask(task)}
                            className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-teal-500/30 hover:text-teal-300"
                          >
                            Details
                          </button>
                          <p className="text-[11px] font-light tracking-wide text-zinc-600">
                            Created {formatDate(task.createdAt)}
                          </p>

                          {canManageTasks && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteTask(task)}
                            disabled={deleteState.loading}
                            aria-label={`Delete task: ${task.title}`}
                            title="Delete task"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-2.5 py-1.5 text-[11px] font-medium tracking-wide text-rose-400 transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 focus:outline-none focus:ring-2 focus:ring-rose-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <svg
                              className="size-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.7"
                              aria-hidden="true"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 10v6m4-6v6"
                              />
                            </svg>
                            {deleteState.loading ? 'Deleting…' : 'Delete'}
                          </button>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col items-start gap-2">
                        <span
                          className={`inline-flex rounded-full border px-3 py-1 text-[10px] font-semibold uppercase tracking-widest ${STATUS_STYLES[task.status]}`}
                        >
                          {STATUS_LABELS[task.status]}
                        </span>

                        {(canManageTasks ||
                          (currentRole === 'EMPLOYEE' && task.assigneeId === user?.id)) &&
                          nextStatuses.length > 0 &&
                          (canManageTasks || task.status !== 'IN_REVIEW') && (
                          <label className="relative w-full">
                            <select
                              aria-label={`Change status for ${task.title}`}
                              value=""
                              disabled={statusState.loading || statusBusy || tasksLoading}
                              onChange={(event) => {
                                const nextStatus = event.target.value as TaskStatus
                                if (nextStatuses.includes(nextStatus)) {
                                  void handleStatusChange(task, nextStatus)
                                }
                              }}
                              className="w-full appearance-none rounded-full border border-white/10 bg-[#050505] px-3 py-1.5 text-[10.5px] font-medium tracking-wide text-zinc-400 outline-none transition-all hover:border-white/20 focus:border-teal-500/50 disabled:opacity-50"
                            >
                              <option value="">Change status…</option>
                              {nextStatuses.map((status) => (
                                <option key={status} value={status} className="bg-zinc-900">
                                  {task.status === 'IN_REVIEW' ? status === 'DONE' ? 'Approve' : 'Request changes' : STATUS_LABELS[status]}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${
                            task.priority === 'URGENT'
                              ? 'bg-rose-400'
                              : task.priority === 'HIGH'
                                ? 'bg-amber-400'
                                : task.priority === 'MEDIUM'
                                  ? 'bg-sky-400'
                                  : 'bg-zinc-500'
                          }`}
                        />
                        <span
                          className={`text-[13px] font-medium tracking-wide ${PRIORITY_STYLES[task.priority]}`}
                        >
                          {PRIORITY_LABELS[task.priority]}
                        </span>
                      </div>

                      <div>
                        <p
                          className={`text-[13px] font-light tracking-wide ${
                            isOverdue(task) ? 'text-rose-400' : 'text-zinc-400'
                          }`}
                        >
                          {formatDate(task.dueDate)}
                        </p>

                        {isOverdue(task) && (
                          <p className="mt-1 text-[9.5px] font-semibold uppercase tracking-wider text-rose-500">
                            Overdue
                          </p>
                        )}

                        {task.assigneeId && (
                          <div className="mt-1 text-[11.5px] font-light text-zinc-400">
                            <DirectoryAvatar directory={!tasksLoading && !tasksError ? avatarDirectory : undefined} userId={task.assigneeId} name="Assigned" showName />
                          </div>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>

              <div className="flex flex-col gap-3 border-t border-white/[0.04] bg-[#050505]/50 px-8 py-5 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
                  Page {pageNumber} · {totalCount} total tasks
                </p>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={offset === 0 || tasksLoading}
                    onClick={() => setOffset((value) => Math.max(0, value - pageSize))}
                    className="rounded-xl border border-white/10 bg-white/5 px-5 py-2.5 text-[12.5px] font-medium tracking-wide text-zinc-300 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    Previous
                  </button>

                  <button
                    type="button"
                    disabled={!hasNextPage || tasksLoading}
                    onClick={() => setOffset((value) => value + pageSize)}
                    className="rounded-xl border border-white/10 bg-white/5 px-5 py-2.5 text-[12.5px] font-medium tracking-wide text-zinc-300 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
        </TimelineWorkspace>
      </div>

      {canManageTasks && editingTask && (
        <TaskEditModal
          task={editingTask}
          organizationId={selectedOrganizationId}
          onClose={() => setEditingTask(null)}
          onSaved={() => {
            setNotice('Task updated successfully.')
            void refetchTasks()
          }}
          members={eligibleAssignees}
          canAssign={canManageTasks && !projectMembersLoading && !projectMembersError && Boolean(projectMembersData)}
        />
      )}

      {commentsTask && commentsTask.organizationId === selectedOrganizationId && commentsTask.projectId === selectedProjectId && (
        <TaskCommentsPanel
          key={commentsTask.id}
          avatarDirectory={avatarDirectory}
          task={commentsTask}
          organizationId={selectedOrganizationId}
          role={currentRole}
          onClose={() => setCommentsTask(null)}
        />
      )}

      {visibleDetailsTask && visibleDetailsTask.organizationId === selectedOrganizationId && visibleDetailsTask.projectId === selectedProjectId && (
        <TaskDetailsPanel
          key={visibleDetailsTask.id}
          task={
            focusedTask?.id === visibleDetailsTask.id
              ? focusedTask
              : tasks.find(item => item.id === visibleDetailsTask.id) ?? visibleDetailsTask
          }
          organizationId={selectedOrganizationId}
          role={currentRole}
          userId={user?.id}
          avatarDirectory={avatarDirectory}
          eligibleAssigneeIds={eligibleAssignees.map((member) => member.user.id)}
          assigneesReady={!projectMembersLoading && !projectMembersError && Boolean(projectMembersData)}
          onClose={() => {
            setDetailsTask(null)
            setFocusedId('')
          }}
          onTaskChanged={() => {
            void refetchTasks()

            if (focusedTask) {
              void destination.refetch().catch(() => {
                setMutationError('Unable to refresh the selected task.')
              })
            }
          }}
        />
      )}

      {canManageTasks && createModalOpen && selectedProjectId && (
        <TaskModal
          onClose={() => {
            if (!createState.loading) {
              setCreateModalOpen(false)
              setMutationError('')
            }
          }}
          onCreate={handleCreate}
          saving={createState.loading}
          error={mutationError}
          members={eligibleAssignees}
          assigneesLoading={projectMembersLoading}
          assigneesError={Boolean(projectMembersError)}
        />
      )}
    </div>
  )
}
