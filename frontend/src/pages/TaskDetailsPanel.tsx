import { isMobileViewport, canDismissMobile } from '../lib/mobile-dismiss'
import GitHubTaskReference from '../features/github/GitHubTaskReference'
import { useApolloClient, useQuery } from '@apollo/client/react'
import type { DocumentNode } from 'graphql'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './TasksPremium.css'
import {
  ADD_CHECKLIST_ITEM, ASSIGN_SUBTASK, CHANGE_SUBTASK_STATUS, CREATE_SUBTASK,
  ADD_TASK_DEPENDENCY, DEPENDENCY_CANDIDATES, REMOVE_TASK_DEPENDENCY, TASK_DEPENDENCIES,
  DELETE_CHECKLIST_ITEM, DELETE_SUBTASK, REORDER_CHECKLIST_ITEMS,
  SET_CHECKLIST_ITEM_COMPLETED, SUBTASKS, TASK_ACTIVITY, TASK_CHECKLIST, TASK_DETAILS_PROJECT_MEMBERS,
  UPDATE_CHECKLIST_ITEM, UPDATE_SUBTASK,
} from './task-details.graphql'
import { TASK_PROGRESS } from './analytics.graphql'
import { DirectoryAvatar } from '../components/DirectoryAvatar'
import type { AvatarDirectory } from '../components/avatar-directory'
import { ProgressBar } from './AnalyticsPanels'
import { validateOptionalText, validateRequiredText } from '../utils/validation'

type Status = 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE'
type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'
type Task = {
  id: string; organizationId: string; projectId: string; title: string
  description: string | null; status: Status; priority: Priority
  assigneeId: string | null; dueDate: string | null; parentId?: string | null
}
type ChecklistItem = { id: string; content: string; completed: boolean; position: number }
type Activity = { id: string; actorId?: string | null; actorName: string | null; type: string; details: string; createdAt: string }

const statusLabels: Record<Status, string> = {
  TODO: 'To do', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', DONE: 'Done',
}
const nextStatuses: Record<Status, Status[]> = {
  TODO: ['IN_PROGRESS'], IN_PROGRESS: ['IN_REVIEW'],
  IN_REVIEW: ['IN_PROGRESS', 'DONE'], DONE: [],
}
const activityLabels: Record<string, string> = {
  TASK_CREATED: 'created the task', TASK_UPDATED: 'updated task details',
  TASK_STATUS_CHANGED: 'changed task status', TASK_ASSIGNED: 'changed assignment',
  TASK_APPROVED: 'approved the work', TASK_CHANGES_REQUESTED: 'requested changes',
  TASK_PRIORITY_CHANGED: 'changed priority', TASK_DEADLINE_CHANGED: 'changed deadline',
  SUBTASK_CREATED: 'created a subtask', SUBTASK_UPDATED: 'updated a subtask',
  SUBTASK_STATUS_CHANGED: 'changed subtask status', SUBTASK_COMPLETED: 'completed a subtask',
  SUBTASK_ASSIGNED: 'changed subtask assignment', SUBTASK_PRIORITY_CHANGED: 'changed subtask priority',
  SUBTASK_DEADLINE_CHANGED: 'changed subtask deadline', SUBTASK_DELETED: 'deleted a subtask',
  SUBTASK_ACTIVITY_SNAPSHOT: 'worked on a deleted subtask',
  CHECKLIST_ITEM_CREATED: 'added a checklist item', CHECKLIST_ITEM_UPDATED: 'edited a checklist item',
  CHECKLIST_ITEM_COMPLETED: 'changed checklist completion', CHECKLIST_ITEM_DELETED: 'deleted a checklist item',
}
const inputClass = 'min-h-10 w-full rounded-xl border border-white/10 bg-[#080808] px-3 py-2 text-sm text-zinc-200 outline-none focus:border-teal-500/50'
const buttonClass = 'rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-300 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40'
const primaryButtonClass = 'rounded-lg bg-teal-500 px-3 py-2 text-xs font-semibold text-black transition hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-40'
const successMessages: Record<string, string> = {
  createSubtask: 'Subtask added.', updateSubtask: 'Subtask updated.', deleteSubtask: 'Subtask deleted.',
  status: 'Subtask status updated.', assign: 'Subtask assignment updated.',
  addItem: 'Checklist item added.', editItem: 'Checklist item updated.', deleteItem: 'Checklist item deleted.',
  completeItem: 'Checklist completion updated.', reorder: 'Checklist order updated.',
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Please try again.'
}

function activityDetails(value: string) {
  try {
    const details: unknown = JSON.parse(value)
    if (!details || typeof details !== 'object' || Array.isArray(details)) return ''
    const data = details as Record<string, unknown>
    if (typeof data.old === 'string' || typeof data.new === 'string' || typeof data.old === 'boolean' || typeof data.new === 'boolean') {
      return `${String(data.old ?? 'None')} → ${String(data.new ?? 'None')}`
    }
    if (Array.isArray(data.changedFields)) return `Changed: ${data.changedFields.filter((field): field is string => typeof field === 'string').join(', ')}`
    if (typeof data.originalType === 'string') return activityLabels[data.originalType] ?? 'Previous subtask activity'
  } catch { /* Ignore older or malformed details. */ }
  return ''
}

function ActivityTimeline({ organizationId, taskId, refreshKey, avatarDirectory }: { organizationId: string; taskId: string; refreshKey: number; avatarDirectory?: AvatarDirectory }) {
  const [moreLoading, setMoreLoading] = useState(false)
  const [moreError, setMoreError] = useState('')
  const { data, loading, error, fetchMore, refetch } = useQuery<{
    taskActivity: { items: Activity[]; nextCursor: string | null; hasMore: boolean }
  }>(TASK_ACTIVITY, {
    variables: { input: { organizationId, taskId, first: 10 } },
    fetchPolicy: 'cache-and-network',
  })
  const previousRefresh = useRef(refreshKey)
  useEffect(() => {
    if (previousRefresh.current === refreshKey) return
    previousRefresh.current = refreshKey
    void refetch({ input: { organizationId, taskId, first: 10 } })
  }, [refreshKey, refetch, organizationId, taskId])
  const page = data?.taskActivity
  async function loadMore() {
    if (!page?.nextCursor || moreLoading) return
    setMoreLoading(true)
    setMoreError('')
    try {
      await fetchMore({
        variables: { input: { organizationId, taskId, first: 10, after: page.nextCursor } },
        updateQuery: (previous, { fetchMoreResult }) => {
          if (!fetchMoreResult) return previous
          const existing = previous.taskActivity.items
          const seen = new Set(existing.map((entry) => entry.id))
          return { taskActivity: {
            ...fetchMoreResult.taskActivity,
            items: [...existing, ...fetchMoreResult.taskActivity.items.filter((entry) => !seen.has(entry.id))],
          } }
        },
      })
    } catch (cause) { setMoreError(message(cause)) }
    finally { setMoreLoading(false) }
  }
  return (
    <section data-tf-detail-section="activity" aria-label="Activity history" className="space-y-3">
      <h3 data-tf-detail-heading="activity" className="text-base font-medium text-white">Activity history</h3>
      {loading && !page && <p role="status" className="text-sm text-zinc-500">Loading activity…</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{message(error)}</p>}
      {!loading && !error && page?.items.length === 0 && <p className="text-sm text-zinc-500">No activity yet.</p>}
      <ol className="space-y-3 border-l border-white/10 pl-4">
        {page?.items.map((entry) => (
          <li key={entry.id} className="relative text-sm text-zinc-300 before:absolute before:-left-[21px] before:top-1.5 before:size-2 before:rounded-full before:bg-teal-500">
            <span className="font-medium text-zinc-100"><DirectoryAvatar directory={!loading && !error ? avatarDirectory : undefined} userId={entry.actorId} name={entry.actorName ?? 'Former team member'} showName /></span>{' '}
            {activityLabels[entry.type] ?? 'updated the task'}
            <time dateTime={entry.createdAt} className="ml-2 text-xs text-zinc-500">{new Date(entry.createdAt).toLocaleString()}</time>
            {activityDetails(entry.details) && <p className="mt-1 break-words text-xs text-zinc-500">{activityDetails(entry.details)}</p>}
          </li>
        ))}
      </ol>
      {moreError && <p role="alert" className="text-sm text-rose-300">{moreError}</p>}
      {page?.hasMore && <button type="button" disabled={moreLoading || loading} onClick={() => void loadMore()} className={buttonClass}>
        {moreLoading ? 'Loading…' : 'Load more activity'}
      </button>}
    </section>
  )
}

export function TaskDetailsPanel({ task, organizationId, role, userId, eligibleAssigneeIds = [], assigneesReady = true, avatarDirectory, onClose, onTaskChanged }: {
  task: Task; organizationId: string; role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE' | undefined
  userId: string | undefined; eligibleAssigneeIds?: string[]; assigneesReady?: boolean
  avatarDirectory?: AvatarDirectory
  onClose: () => void; onTaskChanged: () => void
}) {
  const client = useApolloClient()
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previous = document.activeElement
    dialog.focus({ preventScroll: true })
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      // Do not intercept a different nested/topmost dialog.
      const active = document.activeElement
      const activeDialog = active?.closest('[role="dialog"], [role="alertdialog"]')
      if (activeDialog && activeDialog !== dialog) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      } else if (event.key === 'Tab') {
        const elements = Array.from(dialog.querySelectorAll<HTMLElement>(
          'button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]',
        )).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled, [aria-disabled="true"], [type="hidden"]') && !element.closest('[hidden], [inert]') && element.getClientRects().length > 0)
        const first = elements[0]
        const last = elements[elements.length - 1]
        if (!first || !last) {
          event.preventDefault()
          dialog.focus()
        } else if (!elements.includes(active as HTMLElement) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        }
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('keydown', handleKey)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [task.id])
  const canManage = role === 'ADMIN' || role === 'MANAGER'
  const canComplete = canManage || (role === 'EMPLOYEE' && task.assigneeId === userId)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [activityRefresh, setActivityRefresh] = useState(0)
  const [showSubtaskForm, setShowSubtaskForm] = useState(false)
  const [showChecklistForm, setShowChecklistForm] = useState(false)
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('')
  const [editSubtaskId, setEditSubtaskId] = useState('')
  const [historySubtaskId, setHistorySubtaskId] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editPriority, setEditPriority] = useState<Priority>('MEDIUM')
  const [editDueDate, setEditDueDate] = useState('')
  const [newItem, setNewItem] = useState('')
  const [dependencySearch, setDependencySearch] = useState('')
  const [selectedBlocker, setSelectedBlocker] = useState('')
  const [editItemId, setEditItemId] = useState('')
  const [editItemContent, setEditItemContent] = useState('')
  const scope = { organizationId, taskId: task.id }
  const subtasks = useQuery<{ subtasks: Task[] }>(SUBTASKS, {
    variables: { organizationId, parentId: task.id },
    skip: Boolean(task.parentId), fetchPolicy: 'cache-and-network',
  })
  const checklist = useQuery<{ taskChecklist: { items: ChecklistItem[]; completedCount: number; totalCount: number } }>(TASK_CHECKLIST, {
    variables: { input: scope }, fetchPolicy: 'cache-and-network',
  })
  const taskProgress = useQuery<{ taskProgress: { percent: number; checklistPercent: number; subtasksCompleted: number; subtasksTotal: number; subtaskPercent: number } }>(TASK_PROGRESS, {
    variables: { input: { organizationId, taskId: task.id } }, fetchPolicy: 'cache-and-network',
  })
  const dependencies = useQuery<{ taskDependencies: { blockingTaskId: string; blockingTitle: string; blockingStatus: Status }[] }>(TASK_DEPENDENCIES, {
    variables: { organizationId, taskId: task.id }, fetchPolicy: 'cache-and-network',
  })
  const candidates = useQuery<{ searchProjectTasks: { tasks: { id: string; title: string; status: Status }[] } }>(DEPENDENCY_CANDIDATES, {
    variables: { organizationId, projectId: task.projectId, filters: { search: dependencySearch || undefined, limit: 100 } },
    skip: !canManage, fetchPolicy: 'cache-and-network',
  })
  const members = useQuery<{ projectMembers: { user: { id: string; name: string } | null }[] }>(TASK_DETAILS_PROJECT_MEMBERS, {
    variables: { organizationId, projectId: task.projectId }, skip: !canManage,
  })
  const eligibleIds = new Set(eligibleAssigneeIds)

  async function execute(name: string, mutation: DocumentNode, variables: Record<string, unknown>, refresh: 'subtasks' | 'checklist') {
    if (busy) return false
    setBusy(name)
    setError('')
    setNotice('')
    try {
      await client.mutate({ mutation, variables })
      if (refresh === 'subtasks') {
        await subtasks.refetch()
      } else await checklist.refetch()
      await taskProgress.refetch()
      onTaskChanged()
      setActivityRefresh((value) => value + 1)
      setNotice(successMessages[name] ?? 'Task requirements updated.')
      return true
    } catch (cause) {
      setError(message(cause))
      return false
    } finally { setBusy('') }
  }

  const items = [...(checklist.data?.taskChecklist.items ?? [])].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
  const total = checklist.data?.taskChecklist.totalCount ?? 0
  const completed = checklist.data?.taskChecklist.completedCount ?? 0
  const progress = total ? Math.round((completed / total) * 100) : 0
  async function reorder(index: number, direction: -1 | 1) {
    const next = [...items]
    const swap = index + direction
    if (swap < 0 || swap >= next.length) return
    ;[next[index], next[swap]] = [next[swap], next[index]]
    await execute('reorder', REORDER_CHECKLIST_ITEMS, { input: { ...scope, itemIds: next.map((item) => item.id) } }, 'checklist')
  }

  async function changeDependency(name: 'add' | 'remove', blockingTaskId: string) {
    if (busy) return
    setBusy(`dependency-${name}`)
    setError('')
    setNotice('')
    try {
      await client.mutate({ mutation: name === 'add' ? ADD_TASK_DEPENDENCY : REMOVE_TASK_DEPENDENCY,
        variables: { organizationId, taskId: task.id, blockingTaskId } })
      await dependencies.refetch()
      setSelectedBlocker('')
      setNotice(name === 'add' ? 'Dependency added.' : 'Dependency removed.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy('') }
  }

  return createPortal(
    <div data-tf-details-overlay="true" data-tf-modal-overlay="true" data-tf-mobile-overlay="true"
      onClick={event => {
        if (event.target !== event.currentTarget || !isMobileViewport() || busy) return
        if (canDismissMobile(Boolean(newSubtaskTitle || newItem || editSubtaskId || editItemId || selectedBlocker))) onClose()
      }} className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/80 p-3 backdrop-blur-sm sm:p-6" role="presentation">
      <section ref={dialogRef} tabIndex={-1} data-tf-modal="details" role="dialog" aria-modal="true" aria-label={`Details for ${task.title}`} className="my-6 max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-white/10 bg-[#101012] p-5 shadow-2xl sm:p-8">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 pb-5">
          <div className="min-w-0"><p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-400">Task details</p><h2 className="mt-2 break-words text-xl text-white">{task.title}</h2></div>
          <button data-tf-mobile-close-icon="true" data-tf-close="true" type="button" onClick={onClose} aria-label="Close" title="Close" className={buttonClass}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
            <span className="sr-only">Close</span>
          </button>
        </header>
        <div className="tf-task-details-body">
        {error && <p role="alert" className="mt-4 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
        {notice && <p role="status" className="mt-4 rounded-xl border border-teal-500/20 bg-teal-500/10 p-3 text-sm text-teal-200">{notice}</p>}
        <div className="mt-6 space-y-5">
          {task.assigneeId && <div className="text-xs text-zinc-400"><DirectoryAvatar directory={avatarDirectory} userId={task.assigneeId} name="Assigned" showName /></div>}
          <section aria-label="Task progress" className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
            <div className="flex justify-between text-sm text-zinc-300"><h3>Task progress</h3><span>{taskProgress.data?.taskProgress.percent ?? 0}%</span></div>
            <ProgressBar percent={taskProgress.data?.taskProgress.percent ?? 0} label="Task progress" />
            {taskProgress.loading && !taskProgress.data && <p role="status" className="text-xs text-zinc-500">Loading progress…</p>}
            {taskProgress.error && <p role="alert" className="text-xs text-rose-300">Could not load progress. <button type="button" onClick={() => void taskProgress.refetch()} className="underline">Retry</button></p>}
            {taskProgress.data && <p className="text-xs text-zinc-500">Checklist {taskProgress.data.taskProgress.checklistPercent}% · Subtasks {taskProgress.data.taskProgress.subtasksCompleted}/{taskProgress.data.taskProgress.subtasksTotal} complete ({taskProgress.data.taskProgress.subtaskPercent}%)</p>}
          </section>
          {!task.parentId && <section data-tf-detail-section="subtasks" aria-label="Subtasks" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h3 data-tf-detail-heading="subtasks" className="text-base font-medium text-white">Subtasks</h3><p className="mt-1 text-xs text-zinc-500">Break this task into trackable work.</p></div>
              {canManage && !showSubtaskForm && <button type="button" onClick={() => { setShowSubtaskForm(true); setError(''); setNotice('') }} data-tf-detail-primary="true" className={primaryButtonClass}>+ Add Subtask</button>}
            </div>
            {subtasks.loading && !subtasks.data && <p role="status" className="text-sm text-zinc-500">Loading subtasks…</p>}
            {subtasks.error && <p role="alert" className="text-sm text-rose-300">{message(subtasks.error)} <button type="button" onClick={() => void subtasks.refetch()} className="underline">Retry</button></p>}
            {!subtasks.loading && !subtasks.error && !subtasks.data?.subtasks.length && <p className="text-sm text-zinc-500">No subtasks yet.</p>}
            <div className="space-y-3">{subtasks.data?.subtasks.map((child) => (
              <article key={child.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="break-words text-sm font-medium text-zinc-100">{child.title}</p><p className="mt-1 text-xs text-zinc-500">{statusLabels[child.status]} · {child.priority.toLowerCase()}</p></div>
                  {canManage && <div className="flex gap-2"><button type="button" disabled={Boolean(busy)} onClick={() => { setEditSubtaskId(child.id); setEditTitle(child.title); setEditDescription(child.description ?? ''); setEditPriority(child.priority); setEditDueDate(child.dueDate?.slice(0, 10) ?? '') }} className={buttonClass}>Edit</button>
                    <button type="button" disabled={Boolean(busy)} onClick={() => { if (window.confirm(`Delete subtask “${child.title}”?`)) void execute('deleteSubtask', DELETE_SUBTASK, { organizationId, subtaskId: child.id }, 'subtasks') }} className={buttonClass}>Delete</button></div>}
                </div>
                {editSubtaskId === child.id && canManage && <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); const titleResult = validateRequiredText(editTitle, 'Subtask title', 200); const descriptionResult = validateOptionalText(editDescription, 'Subtask description', 5000); if (!titleResult.valid || !descriptionResult.valid) { setError(titleResult.message || descriptionResult.message); return } void execute('updateSubtask', UPDATE_SUBTASK, { input: { organizationId, taskId: child.id, title: editTitle.trim(), description: editDescription.trim() || null, priority: editPriority, dueDate: editDueDate ? new Date(`${editDueDate}T12:00:00`).toISOString() : null } }, 'subtasks').then((saved) => { if (saved) setEditSubtaskId('') }) }}>
                  <input aria-label="Subtask title" maxLength={200} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} className={inputClass} />
                  <select aria-label="Subtask priority" value={editPriority} onChange={(event) => setEditPriority(event.target.value as Priority)} className={inputClass}>{(['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const).map((value) => <option key={value} value={value}>{value}</option>)}</select>
                  <textarea aria-label="Subtask description" maxLength={5000} value={editDescription} onChange={(event) => setEditDescription(event.target.value)} className={inputClass} />
                  <input aria-label="Subtask due date" type="date" value={editDueDate} onChange={(event) => setEditDueDate(event.target.value)} className={inputClass} />
                  <div className="flex gap-2"><button disabled={Boolean(busy)} className={buttonClass}>Save subtask</button><button type="button" onClick={() => setEditSubtaskId('')} className={buttonClass}>Cancel</button></div>
                </form>}
                {child.assigneeId && <div className="mt-2 text-xs text-zinc-400"><DirectoryAvatar directory={!subtasks.loading && !subtasks.error ? avatarDirectory : undefined} userId={child.assigneeId} name="Assigned" showName /></div>}
                <div className="mt-3 flex flex-wrap gap-3">
                  {(canManage || (role === 'EMPLOYEE' && child.assigneeId === userId && child.status !== 'IN_REVIEW')) && nextStatuses[child.status].length > 0 && <select aria-label={`Status for ${child.title}`} defaultValue="" disabled={Boolean(busy)} onChange={(event) => { const status = event.target.value as Status; if (nextStatuses[child.status].includes(status)) void execute('status', CHANGE_SUBTASK_STATUS, { input: { organizationId, taskId: child.id, status } }, 'subtasks') }} className={inputClass}><option value="">Change status…</option>{nextStatuses[child.status].map((status) => <option key={status} value={status}>{child.status === 'IN_REVIEW' ? status === 'DONE' ? 'Approve' : 'Request changes' : statusLabels[status]}</option>)}</select>}
                  {canManage && <select aria-label={`Assignee for ${child.title}`} value={child.assigneeId ?? ''} disabled={Boolean(busy) || members.loading || Boolean(members.error) || !assigneesReady} onChange={(event) => void execute('assign', ASSIGN_SUBTASK, { input: { organizationId, taskId: child.id, assigneeId: event.target.value || null } }, 'subtasks')} className={inputClass}><option value="">Unassigned</option>{members.data?.projectMembers.map(({ user }) => user && (role === 'ADMIN' || eligibleIds.has(user.id)) && <option key={user.id} value={user.id}>{user.name}</option>)}</select>}
                </div>
                <button type="button" onClick={() => setHistorySubtaskId((value) => value === child.id ? '' : child.id)} className={`mt-3 ${buttonClass}`}>
                  {historySubtaskId === child.id ? 'Hide history' : 'View history'}
                </button>
                {historySubtaskId === child.id && <div className="mt-4 border-t border-white/10 pt-4"><ActivityTimeline key={child.id} organizationId={organizationId} taskId={child.id} refreshKey={activityRefresh} avatarDirectory={avatarDirectory} /></div>}
              </article>
            ))}</div>
            {members.error && canManage && <p role="alert" className="text-sm text-rose-300">Could not load project assignees: {message(members.error)}</p>}
            {canManage && showSubtaskForm && <form aria-label="Add Subtask form" onSubmit={(event) => { event.preventDefault(); const title = newSubtaskTitle.trim(); const result = validateRequiredText(title, 'Subtask title', 200); if (!result.valid) { setError(result.message); return } void execute('createSubtask', CREATE_SUBTASK, { input: { organizationId, projectId: task.projectId, parentId: task.id, title } }, 'subtasks').then((saved) => { if (saved) { setNewSubtaskTitle(''); setShowSubtaskForm(false) } }) }} className="rounded-xl border border-teal-500/20 bg-teal-500/[0.04] p-3"><label htmlFor="new-subtask-title" className="mb-2 block text-xs font-medium text-zinc-300">Subtask title</label><div className="flex flex-col gap-2 sm:flex-row"><input id="new-subtask-title" aria-label="New subtask title" autoFocus value={newSubtaskTitle} maxLength={200} onChange={(event) => setNewSubtaskTitle(event.target.value)} placeholder="What needs to be done?" className={inputClass} /><button disabled={Boolean(busy) || !newSubtaskTitle.trim()} data-tf-detail-primary="true" className={primaryButtonClass}>{busy === 'createSubtask' ? 'Adding…' : 'Add Subtask'}</button><button type="button" disabled={Boolean(busy)} onClick={() => { setShowSubtaskForm(false); setNewSubtaskTitle('') }} className={buttonClass}>Cancel</button></div></form>}
          </section>}

          <section data-tf-detail-section="checklist" aria-label="Checklist" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 data-tf-detail-heading="checklist" className="text-base font-medium text-white">Checklist</h3><p className="mt-1 text-xs text-zinc-500">Define the acceptance steps for this task.</p></div><div className="flex items-center gap-3"><span className="text-xs text-zinc-400">{completed}/{total} complete · {progress}%</span>{canManage && !showChecklistForm && <button type="button" onClick={() => { setShowChecklistForm(true); setError(''); setNotice('') }} data-tf-detail-primary="true" className={primaryButtonClass}>+ Add Checklist Item</button>}</div></div>
            <div role="progressbar" aria-label="Checklist progress" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full bg-teal-500 transition-all" style={{ width: `${progress}%` }} /></div>
            {checklist.loading && !checklist.data && <p role="status" className="text-sm text-zinc-500">Loading checklist…</p>}
            {checklist.error && <p role="alert" className="text-sm text-rose-300">{message(checklist.error)} <button type="button" onClick={() => void checklist.refetch()} className="underline">Retry</button></p>}
            {!checklist.loading && !checklist.error && items.length === 0 && <p className="text-sm text-zinc-500">No checklist items yet.</p>}
            <ol className="space-y-2">{items.map((item, index) => <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] p-3">
              <input type="checkbox" aria-label={`Complete ${item.content}`} checked={item.completed} disabled={!canComplete || Boolean(busy)} onChange={(event) => void execute('completeItem', SET_CHECKLIST_ITEM_COMPLETED, { input: { ...scope, itemId: item.id, completed: event.target.checked } }, 'checklist')} className="accent-teal-500" />
              {editItemId === item.id ? <form className="flex min-w-0 flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); const content = editItemContent.trim(); const result = validateRequiredText(content, 'Checklist content', 500); if (!result.valid) { setError(result.message); return } void execute('editItem', UPDATE_CHECKLIST_ITEM, { input: { ...scope, itemId: item.id, content } }, 'checklist').then((saved) => { if (saved) setEditItemId('') }) }}><input aria-label="Edit checklist content" className={inputClass} maxLength={500} value={editItemContent} onChange={(event) => setEditItemContent(event.target.value)} /><button disabled={Boolean(busy)} className={buttonClass}>Save</button></form> : <span className={`min-w-0 flex-1 break-words text-sm ${item.completed ? 'text-zinc-500 line-through' : 'text-zinc-200'}`}>{item.content}</span>}
              {canManage && <div className="flex gap-1"><button type="button" aria-label={`Move ${item.content} up`} disabled={Boolean(busy) || index === 0} onClick={() => void reorder(index, -1)} className={buttonClass}>↑</button><button type="button" aria-label={`Move ${item.content} down`} disabled={Boolean(busy) || index === items.length - 1} onClick={() => void reorder(index, 1)} className={buttonClass}>↓</button><button type="button" disabled={Boolean(busy)} onClick={() => { setEditItemId(item.id); setEditItemContent(item.content) }} className={buttonClass}>Edit</button><button type="button" disabled={Boolean(busy)} onClick={() => { if (window.confirm('Delete this checklist item?')) void execute('deleteItem', DELETE_CHECKLIST_ITEM, { input: { ...scope, itemId: item.id } }, 'checklist') }} className={buttonClass}>Delete</button></div>}
            </li>)}</ol>
            {canManage && showChecklistForm && <form aria-label="Add Checklist Item form" onSubmit={(event) => { event.preventDefault(); const content = newItem.trim(); const result = validateRequiredText(content, 'Checklist content', 500); if (!result.valid) { setError(result.message); return } void execute('addItem', ADD_CHECKLIST_ITEM, { input: { ...scope, content } }, 'checklist').then((saved) => { if (saved) { setNewItem(''); setShowChecklistForm(false) } }) }} className="rounded-xl border border-teal-500/20 bg-teal-500/[0.04] p-3"><label htmlFor="new-checklist-item" className="mb-2 block text-xs font-medium text-zinc-300">Checklist item</label><div className="flex flex-col gap-2 sm:flex-row"><input id="new-checklist-item" aria-label="New checklist item" autoFocus className={inputClass} maxLength={500} value={newItem} onChange={(event) => setNewItem(event.target.value)} placeholder="What must be completed?" /><button disabled={Boolean(busy) || !newItem.trim()} data-tf-detail-primary="true" className={primaryButtonClass}>{busy === 'addItem' ? 'Adding…' : 'Add Checklist Item'}</button><button type="button" disabled={Boolean(busy)} onClick={() => { setShowChecklistForm(false); setNewItem('') }} className={buttonClass}>Cancel</button></div></form>}
          </section>
          <section data-tf-detail-section="dependencies" aria-label="Dependencies" className="space-y-3">
            <h3 data-tf-detail-heading="dependencies" className="text-base font-medium text-white">Dependencies</h3>
            {dependencies.loading && !dependencies.data && <p role="status" className="text-sm text-zinc-500">Loading dependencies…</p>}
            {dependencies.error && <p role="alert" className="text-sm text-rose-300">Could not load dependencies. <button type="button" onClick={() => void dependencies.refetch()} className="underline">Retry</button></p>}
            {!dependencies.loading && !dependencies.error && dependencies.data?.taskDependencies.length === 0 && <p className="text-sm text-zinc-500">No dependencies yet.</p>}
            <ul className="space-y-2">{dependencies.data?.taskDependencies.map((dependency) =>
              <li key={dependency.blockingTaskId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-3 text-sm text-zinc-200">
                <span>{dependency.blockingTitle} · {statusLabels[dependency.blockingStatus]}{dependency.blockingStatus !== 'DONE' && <span className="ml-2 text-amber-400">Blocking</span>}</span>
                {canManage && <button type="button" disabled={Boolean(busy)} onClick={() => void changeDependency('remove', dependency.blockingTaskId)} className={buttonClass}>Remove</button>}
              </li>)}</ul>
            {canManage && <div className="space-y-2 rounded-xl border border-white/10 p-3">
              <label className="block text-xs text-zinc-400">Find a task in this project<input type="search" value={dependencySearch} onChange={(event) => setDependencySearch(event.target.value)} maxLength={100} className={`mt-2 ${inputClass}`} /></label>
              <select aria-label="Blocking task" value={selectedBlocker} onChange={(event) => setSelectedBlocker(event.target.value)} disabled={candidates.loading || Boolean(candidates.error)} className={inputClass}>
                <option value="">Choose a blocking task…</option>
                {candidates.data?.searchProjectTasks.tasks.filter((candidate) => candidate.id !== task.id && !dependencies.data?.taskDependencies.some((dependency) => dependency.blockingTaskId === candidate.id)).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title} ({statusLabels[candidate.status]})</option>)}
              </select>
              {candidates.loading && <p role="status" className="text-xs text-zinc-500">Loading project tasks…</p>}
              {candidates.error && <p role="alert" className="text-xs text-rose-300">Could not load project tasks. <button type="button" onClick={() => void candidates.refetch()} className="underline">Retry</button></p>}
              <button type="button" disabled={!selectedBlocker || Boolean(busy) || candidates.loading || Boolean(candidates.error)} onClick={() => void changeDependency('add', selectedBlocker)} data-tf-detail-primary="true" className={primaryButtonClass}>Add dependency</button>
            </div>}
          </section>
          {import.meta.env.VITE_GITHUB_INTEGRATION_ENABLED === 'true' && (
            <GitHubTaskReference key={task.id} taskId={task.id} />
          )}
          <ActivityTimeline key={task.id} organizationId={organizationId} taskId={task.id} refreshKey={activityRefresh} avatarDirectory={avatarDirectory} />
        </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
