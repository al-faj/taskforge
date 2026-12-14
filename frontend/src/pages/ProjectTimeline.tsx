import SprintWorkspace from './LazySprintWorkspace'
import { useMemo, useState, useId, useEffect, useRef } from 'react'
import type { ReactNode, FormEvent } from 'react'
import { useApolloClient, useQuery } from '@apollo/client/react'
import { ORGANIZATION_PROJECTS } from './tasks.graphql'
import {
  PROJECT_TIMELINE,
  UPDATE_TIMELINE_TASK,
  UPDATE_TIMELINE_SUBTASK,
} from './project-timeline.graphql'

type TimelineTask = {
  id: string
  parentId: string | null
  title: string
  status: 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE'
  priority: string
  assigneeId: string | null
  startDate: string | null
  dueDate: string | null
  progress: number
}

type Timeline = {
  projectId: string
  archived: boolean
  canEditSchedule: boolean
  progress: number
  tasks: TimelineTask[]
  dependencies: { taskId: string; blockingTaskId: string }[]
}

type Props = {
  organizationId: string
  projectId: string
  canManage: boolean
  onSaved: () => Promise<unknown>
}

const DAY = 86400000
const ROW = 52
const HEADER = 40

const colors: Record<TimelineTask['status'], string> = {
  TODO: '#64748b',
  IN_PROGRESS: '#8271e8',
  IN_REVIEW: '#d97706',
  DONE: '#16a34a',
}

const button = 'cursor-pointer rounded-lg border border-current/20 px-3 py-1.5 text-[13px] hover:bg-current/10 disabled:cursor-not-allowed disabled:opacity-40'

function day(value: string | null) {
  if (!value) return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp)
    ? Math.floor(timestamp / DAY)
    : null
}

function dateLabel(value: number) {
  return new Date(value * DAY).toISOString().slice(0, 10)
}

function orderedTasks(tasks: TimelineTask[]) {
  const children = new Map<string, TimelineTask[]>()
  const ids = new Set(tasks.map(task => task.id))

  for (const task of tasks) {
    if (task.parentId && ids.has(task.parentId)) {
      const group = children.get(task.parentId) ?? []
      group.push(task)
      children.set(task.parentId, group)
    }
  }

  const seen = new Set<string>()
  const result: TimelineTask[] = []

  function append(task: TimelineTask) {
    if (seen.has(task.id)) return
    seen.add(task.id)
    result.push(task)
    for (const child of children.get(task.id) ?? []) {
      if (!seen.has(child.id)) {
        seen.add(child.id)
        result.push(child)
      }
    }
  }

  tasks.filter(task => !task.parentId || !ids.has(task.parentId))
    .forEach(append)
  tasks.forEach(append)

  return result
}

function GanttChart({ timeline }: { timeline: Timeline }) {
  const arrowId = useId()
  const [showDependencies, setShowDependencies] = useState(true)

  const rows = useMemo(
    () => orderedTasks(timeline.tasks),
    [timeline.tasks],
  )

  const [today, setToday] = useState(() => Math.floor(Date.now() / DAY))

  useEffect(() => {
    const timer = window.setInterval(() => {
      setToday(Math.floor(Date.now() / DAY))
    }, 60000)

    return () => window.clearInterval(timer)
  }, [])

  const dates = rows.flatMap(task =>
    [day(task.startDate), day(task.dueDate)]
      .filter((value): value is number => value !== null),
  )

  const first = Math.min(today, ...dates) - 2
  const last = Math.max(today, ...dates) + 3
  const span = Math.max(14, last - first + 1)
  const width = Math.min(3600, Math.max(840, span * 32))
  const scale = width / span

  const positions = new Map(
    rows.map((task, index) => [task.id, index]),
  )

  function bounds(task: TimelineTask) {
    const start = day(task.startDate)
    const end = day(task.dueDate)

    if (start === null || end === null || end < start) {
      return null
    }

    return {
      x: (start - first) * scale,
      width: Math.max(2, (end - start + 1) * scale),
    }
  }

  const tickStep = Math.max(1, Math.ceil(112 / scale))
  const ticks = Array.from(
    { length: Math.ceil(span / tickStep) },
    (_, index) => index * tickStep,
  ).filter(tick => tick * scale <= width - 100)

  const scheduled = rows.filter(task => bounds(task) !== null).length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm opacity-70">
          {scheduled} scheduled · {rows.length - scheduled} unscheduled or incomplete
        </p>
        <button
          type="button"
          className={button}
          aria-pressed={showDependencies}
          onClick={() => setShowDependencies(value => !value)}
        >
          {showDependencies ? 'Hide dependencies' : 'Show dependencies'}
        </button>
      </div>

      <div
        className="max-h-[65vh] overflow-auto rounded-xl border border-current/15"
        tabIndex={0}
        aria-label="Project Gantt chart"
      >
        <div className="flex w-max min-w-full">
          <div className="w-[250px] shrink-0 border-r border-current/15">
            <div className="px-4 py-3 text-xs font-semibold" style={{ height: HEADER }}>
              Task / Progress
            </div>

            {rows.map(task => (
              <div
                key={task.id}
                className="flex flex-col justify-center border-t border-current/10 px-4 text-sm"
                style={{ height: ROW, paddingLeft: task.parentId ? 32 : 16 }}
              >
                <span className="truncate" title={task.title}>
                  {task.parentId ? '↳ ' : ''}{task.title}
                </span>
                <span className="text-xs opacity-65">
                  {task.progress}% · {task.status.replaceAll('_', ' ')}
                </span>
              </div>
            ))}
          </div>

          <div className="relative shrink-0" style={{ width }}>
            <div className="relative border-b border-current/15" style={{ height: HEADER }}>
              {ticks.map(tick => (
                <span data-tf-plan="date-tick"
                  key={tick}
                  className="absolute top-3 whitespace-nowrap text-xs opacity-70"
                  style={{ left: tick * scale }}
                >
                  {dateLabel(first + tick)}
                </span>
              ))}
            </div>

            <div
              className="pointer-events-none absolute bottom-0 top-0 z-10 border-l border-dashed border-rose-400"
              style={{ left: (today - first) * scale }}
              title="Today"
            >
              <span data-tf-plan="today" className="bg-rose-600 px-1 text-[10px] text-white">Today</span>
            </div>

            {rows.map(task => {
              const bar = bounds(task)

              return (
                <div
                  key={task.id}
                  className="relative border-b border-current/10"
                  style={{ height: ROW }}
                >
                  {bar ? (
                    <div
                      className="absolute top-4 h-7 overflow-hidden rounded-md"
                      style={{
                        left: bar.x,
                        width: bar.width,
                        backgroundColor: `color-mix(in srgb, ${colors[task.status]} 12%, var(--app-surface))`,
                        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${colors[task.status]} 48%, var(--app-border))`,
                      }}
                      role="img"
                      aria-label={task.title + ': ' + task.progress + '% complete'}
                      title={task.title + ' | ' + task.startDate + ' → ' + task.dueDate}
                    >
                      <div
                        className="absolute inset-y-0 left-0 rounded-sm"
                        style={{
                          width: Math.max(0, Math.min(100, task.progress)) + '%',
                          backgroundColor: `color-mix(in srgb, ${colors[task.status]} 48%, var(--app-surface))`,
                        }}
                      />
                    </div>
                  ) : (
                    <span className="absolute left-3 top-5 text-xs opacity-60">
                      {task.startDate || task.dueDate
                        ? 'Incomplete schedule'
                        : 'Unscheduled'}
                    </span>
                  )}
                </div>
              )
            })}

            {showDependencies && (
              <svg
                className="pointer-events-none absolute left-0 top-0"
                width={width}
                height={HEADER + rows.length * ROW}
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id={arrowId}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0 0 L6 3 L0 6 Z" fill="#94a3b8" />
                  </marker>
                </defs>
                {timeline.dependencies.map(edge => {
                  const from = positions.get(edge.blockingTaskId)
                  const to = positions.get(edge.taskId)

                  if (from === undefined || to === undefined) return null

                  const a = bounds(rows[from])
                  const b = bounds(rows[to])
                  if (!a || !b) return null

                  const x1 = a.x + a.width
                  const x2 = b.x
                  const y1 = HEADER + from * ROW + 30
                  const y2 = HEADER + to * ROW + 30
                  const middle = x1 + 8

                  return (
                    <path
                      key={edge.taskId + ':' + edge.blockingTaskId}
                      data-testid="timeline-dependency"
                      d={'M' + x1 + ' ' + y1 + ' H' + middle + ' V' + y2 + ' H' + x2}
                      fill="none"
                      stroke="#94a3b8"
                      strokeWidth="1.2"
                      opacity="0.65"
                      markerEnd={'url(#' + arrowId + ')'}
                    />
                  )
                })}
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function inputValue(value: string | null) {
  return value ? new Date(value).toISOString().slice(0, 19) : ''
}

function ScheduleEditor({
  task,
  organizationId,
  onSaved,
  onCancel,
}: {
  task: TimelineTask
  organizationId: string
  onSaved: () => Promise<void>
  onCancel: () => void
}) {
  const client = useApolloClient()
  const [start, setStart] = useState(inputValue(task.startDate))
  const [due, setDue] = useState(inputValue(task.dueDate))
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || busy || saved) return

    setError('')

    const input: {
      organizationId: string
      taskId: string
      startDate?: string | null
      dueDate?: string | null
    } = { organizationId, taskId: task.id }

    const startChanged = start !== inputValue(task.startDate)
    const dueChanged = due !== inputValue(task.dueDate)

    const nextStart = startChanged
      ? start ? new Date(start + 'Z') : null
      : task.startDate ? new Date(task.startDate) : null

    const nextDue = dueChanged
      ? due ? new Date(due + 'Z') : null
      : task.dueDate ? new Date(task.dueDate) : null

    if (
      (nextStart && !Number.isFinite(nextStart.getTime())) ||
      (nextDue && !Number.isFinite(nextDue.getTime())) ||
      (nextStart && nextDue && nextStart > nextDue)
    ) {
      setError('Start date must not be later than the due date.')
      return
    }

    if (!startChanged && !dueChanged) {
      onCancel()
      return
    }

    if (startChanged) input.startDate = nextStart?.toISOString() ?? null
    if (dueChanged) input.dueDate = nextDue?.toISOString() ?? null

    submitting.current = true
    setBusy(true)

    try {
      await client.mutate({
        mutation: task.parentId
          ? UPDATE_TIMELINE_SUBTASK
          : UPDATE_TIMELINE_TASK,
        variables: { input },
        fetchPolicy: 'no-cache',
      })

      setSaved(true)

      try {
        await onSaved()
      } catch {
        setError('Schedule saved, but refresh failed. Reopen the timeline.')
      }
    } catch {
      setError('Unable to save schedule. Refresh and try again.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={submit}
      className="space-y-4 rounded-xl border border-current/15 p-4"
      aria-label="Edit task schedule"
    >
      <h4 className="font-medium">{task.title}</h4>
      <p className="text-xs opacity-65">Dates and times are displayed in UTC.</p>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-2 text-sm">
          Start date (UTC)
          <input
            type="datetime-local"
            step="1"
            value={start}
            disabled={busy || saved}
            onChange={event => setStart(event.target.value)}
            className="rounded-lg border border-current/20 bg-transparent p-2"
          />
        </label>

        <label className="grid gap-2 text-sm">
          Due date (UTC)
          <input
            type="datetime-local"
            step="1"
            value={due}
            disabled={busy || saved}
            onChange={event => setDue(event.target.value)}
            className="rounded-lg border border-current/20 bg-transparent p-2"
          />
        </label>
      </div>

      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}

      <div className="flex gap-3">
        <button data-tf-plan="primary"
          type="submit"
          disabled={busy || saved}
          className={button}
        >
          {busy ? 'Saving…' : 'Save schedule'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className={button}
        >
          {saved ? 'Close' : 'Cancel'}
        </button>
      </div>
    </form>
  )
}

export function ProjectTimelinePanel(props: Props) {
  const { organizationId, projectId, canManage, onSaved } = props

  const { data, loading, error, refetch } = useQuery<{
    projectTimeline: Timeline
  }>(PROJECT_TIMELINE, {
    variables: { organizationId, projectId },
    fetchPolicy: 'no-cache',
    notifyOnNetworkStatusChange: true,
  })

  const [editingId, setEditingId] = useState('')
  const [notice, setNotice] = useState('')

  if (error) {
    return (
      <div className="space-y-3 p-5">
        <p role="alert">Unable to load project timeline.</p>
        <button
          type="button"
          className={button}
          onClick={() => { void refetch().catch(() => undefined) }}
        >
          Retry
        </button>
      </div>
    )
  }

  if (!data || data.projectTimeline.projectId !== projectId) {
    return <p role="status" className="p-5">Loading timeline…</p>
  }

  const timeline = data.projectTimeline
  const canEdit = canManage && timeline.canEditSchedule && !timeline.archived
  const editing = timeline.tasks.find(task => task.id === editingId)

  return (
    <section data-tf-plan="timeline" className="mt-6 space-y-5 rounded-2xl border border-current/15 p-5">
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h3 className="text-xl font-medium">Project Timeline</h3>
          <p className="mt-1 text-sm opacity-65">
            {timeline.archived || !canEdit ? 'Read-only schedule' : 'Manage task schedules'}
          </p>
        </div>
        <span className="text-sm font-semibold">
          Project progress: {timeline.progress}%
        </span>
      </div>

      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Refreshing timeline…</p>}

      {timeline.tasks.length ? (
        <GanttChart timeline={timeline} />
      ) : (
        <p>No tasks in this project yet.</p>
      )}

      {canEdit && timeline.tasks.length > 0 && (
        <label className="grid max-w-md gap-2 text-sm">
          Select task to edit schedule
          <select
            className="cursor-pointer rounded-lg border border-current/20 bg-transparent p-2"
            value={editingId}
            onChange={event => {
              setNotice('')
              setEditingId(event.target.value)
            }}
          >
            <option value="">Choose task…</option>
            {orderedTasks(timeline.tasks).map(task => (
              <option key={task.id} value={task.id}>
                {task.parentId ? '↳ ' : ''}{task.title}
              </option>
            ))}
          </select>
        </label>
      )}

      {canEdit && editing && (
        <ScheduleEditor
          key={editing.id}
          task={editing}
          organizationId={organizationId}
          onCancel={() => setEditingId('')}
          onSaved={async () => {
            await Promise.all([refetch(), onSaved()])
            setEditingId('')
            setNotice('Schedule updated successfully.')
          }}
        />
      )}
    </section>
  )
}


function ArchivedTimelineWorkspace({
  organizationId,
}: {
  organizationId: string
}) {
  const [projectId, setProjectId] = useState('')

  const { data, loading, error } = useQuery<{
    projects: {
      id: string
      organizationId: string
      name: string
      status: string
    }[]
  }>(ORGANIZATION_PROJECTS, {
    variables: { organizationId, includeArchived: true },
    fetchPolicy: 'no-cache',
  })

  if (error) {
    return <p role="alert">Unable to load archived projects.</p>
  }

  if (loading || !data) {
    return <p role="status">Loading archived projects…</p>
  }

  const projects = data.projects.filter(project =>
    project.organizationId === organizationId &&
    project.status === 'ARCHIVED',
  )

  const selected = projects.find(project => project.id === projectId)

  return (
    <section data-tf-plan="archive" className="mt-5 space-y-4">
      <h3 className="text-xl font-medium">Archived project timelines</h3>

      {projects.length === 0 ? (
        <p data-tf-plan="archive-empty">No archived projects available.</p>
      ) : (
        <label className="grid max-w-md gap-2 text-sm">
          Archived project
          <select
            value={selected?.id ?? ''}
            onChange={event => setProjectId(event.target.value)}
            className="cursor-pointer rounded-lg border border-current/20 bg-transparent p-2"
          >
            <option value="">Choose archived project…</option>
            {projects.map(project => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {selected && (
        <ProjectTimelinePanel
          key={organizationId + ':' + selected.id}
          organizationId={organizationId}
          projectId={selected.id}
          canManage={false}
          onSaved={async () => undefined}
        />
      )}
    </section>
  )
}

export default function TimelineWorkspace({
  children,
  ...props
}: Props & { children: ReactNode }) {
  const [view, setView] = useState<'list' | 'timeline' | 'archived' | 'sprint'>('list')

  return (
    <>
      {props.organizationId && (
        <div className="mt-6 flex gap-2" aria-label="Task view">
          <button
            type="button"
            className={button}
            aria-pressed={view === 'list'}
            onClick={() => setView('list')}
          >
            List view
          </button>
          <button
            type="button"
            className={button}
            aria-pressed={view === 'timeline'}
            disabled={!props.projectId}
            onClick={() => setView('timeline')}
          >
            Timeline view
          </button>
          <button
            type="button"
            className={button}
            aria-pressed={view === 'sprint'}
            disabled={!props.projectId}
            onClick={() => setView('sprint')}
          >
            Sprint board
          </button>
          <button
            type="button"
            className={button}
            aria-pressed={view === 'archived'}
            onClick={() => setView('archived')}
          >
            Archived timelines
          </button>
        </div>
      )}

      {view === 'sprint' && props.organizationId && props.projectId ? (
        <SprintWorkspace
          key={props.organizationId + ':' + props.projectId}
          organizationId={props.organizationId}
          projectId={props.projectId}
          canManage={props.canManage}
        />
      ) : view === 'archived' && props.organizationId ? (
        <ArchivedTimelineWorkspace
          key={props.organizationId}
          organizationId={props.organizationId}
        />
      ) : view === 'timeline' && props.organizationId && props.projectId ? (
        <ProjectTimelinePanel
          key={props.organizationId + ':' + props.projectId}
          {...props}
        />
      ) : children}
    </>
  )
}
