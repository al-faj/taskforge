import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useApolloClient, useQuery } from '@apollo/client/react'
import {
  SPRINT_WORKSPACE,
  CREATE_SPRINT,
  UPDATE_SPRINT,
  ADD_SPRINT_TASK,
  REMOVE_SPRINT_TASK,
  START_SPRINT,
  COMPLETE_SPRINT,
} from './sprints.graphql'

type SprintStatus = 'PLANNED' | 'ACTIVE' | 'COMPLETED'
type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE'

type Sprint = {
  id: string
  name: string
  goal: string | null
  status: SprintStatus
  startDate: string
  endDate: string
  startedAt: string | null
  completedAt: string | null
  baselineTaskCount: number | null
  updatedAt: string
}

type Task = {
  taskId: string
  title: string
  status: TaskStatus
}

type BurndownPoint = {
  at: string
  ideal: number
  actual: number | null
}

type VelocityPoint = {
  sprintId: string
  name: string
  completedAt: string
  plannedTasks: number
  completedTasks: number
}

type Workspace = {
  projectId: string
  canManage: boolean
  activeSprintId: string | null
  hasMore: boolean
  sprints: Sprint[]
  selectedSprint: Sprint | null
  board: Task[]
  backlog: Task[]
  completedTasks: number
  totalTasks: number
  progress: number
  burndownHistoryAvailable: boolean
  burndown: BurndownPoint[]
  velocity: VelocityPoint[]
}

type Props = {
  organizationId: string
  projectId: string
  canManage: boolean
}

const button =
  'cursor-pointer rounded-lg border border-current/20 px-3 py-1.5 text-[13px] font-medium hover:bg-current/5 disabled:cursor-not-allowed disabled:opacity-40'

const panel =
  'rounded-xl border border-current/15 bg-[var(--app-surface)] p-4'

const inputClass =
  'min-h-9 w-full rounded-lg border border-current/20 bg-transparent px-2.5 py-1.5 text-[13px]'

const columns: { status: TaskStatus; label: string }[] = [
  { status: 'TODO', label: 'To do' },
  { status: 'IN_PROGRESS', label: 'In progress' },
  { status: 'IN_REVIEW', label: 'In review' },
  { status: 'DONE', label: 'Done' },
]

function utcInput(value?: string) {
  return value
    ? new Date(value).toISOString().slice(0, 23)
    : ''
}

function dateLabel(value: string) {
  return new Date(value).toISOString().slice(0, 10)
}

function SprintForm({
  sprint,
  busy,
  onCancel,
  onSubmit,
}: {
  sprint: Sprint | null
  busy: boolean
  onCancel: () => void
  onSubmit: (details: {
    name: string
    goal: string | null
    startDate: string
    endDate: string
  }) => Promise<void>
}) {
  const [name, setName] = useState(sprint?.name ?? '')
  const [goal, setGoal] = useState(sprint?.goal ?? '')
  const [start, setStart] = useState(utcInput(sprint?.startDate))
  const [end, setEnd] = useState(utcInput(sprint?.endDate))
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return

    setError('')

    const a = new Date(start + 'Z')
    const b = new Date(end + 'Z')

    if (!name.trim() || name.trim().length > 120) {
      setError('Enter a valid sprint name.')
      return
    }

    if (
      !Number.isFinite(a.getTime()) ||
      !Number.isFinite(b.getTime()) ||
      a >= b
    ) {
      setError('Sprint end date must be later than its start date.')
      return
    }

    await onSubmit({
      name: name.trim(),
      goal: goal.trim() || null,
      startDate: a.toISOString(),
      endDate: b.toISOString(),
    })
  }

  return (
    <form onSubmit={submit} className={panel + ' space-y-4'}>
      <h3 className="font-semibold">
        {sprint ? 'Edit sprint' : 'Create sprint'}
      </h3>

      <label className="block space-y-1">
        <span>Sprint name</span>
        <input
          className={inputClass}
          required
          maxLength={120}
          value={name}
          disabled={busy}
          onChange={event => setName(event.target.value)}
        />
      </label>

      <label className="block space-y-1">
        <span>Sprint goal</span>
        <textarea
          className={inputClass}
          maxLength={2000}
          value={goal}
          disabled={busy}
          onChange={event => setGoal(event.target.value)}
        />
      </label>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1">
          <span>Sprint start (UTC)</span>
          <input
            type="datetime-local"
            step="0.001"
            className={inputClass}
            required
            value={start}
            disabled={busy}
            onChange={event => setStart(event.target.value)}
          />
        </label>

        <label className="block space-y-1">
          <span>Sprint end (UTC)</span>
          <input
            type="datetime-local"
            step="0.001"
            className={inputClass}
            required
            value={end}
            disabled={busy}
            onChange={event => setEnd(event.target.value)}
          />
        </label>
      </div>

      {error && <p role="alert">{error}</p>}

      <div className="flex gap-2">
        <button className={button} disabled={busy} type="submit">
          Save sprint
        </button>
        <button
          className={button}
          disabled={busy}
          type="button"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

function BurndownChart({
  points,
  historyAvailable,
}: {
  points: BurndownPoint[]
  historyAvailable: boolean
}) {
  if (!points.length) {
    return (
      <section className={panel}>
        <h3 className="font-semibold">Sprint burndown</h3>
        <p className="mt-2 text-sm opacity-70">
          Burndown becomes available after the sprint starts.
        </p>
      </section>
    )
  }

  const first = new Date(points[0].at).getTime()
  const last = new Date(points[points.length - 1].at).getTime()
  const duration = Math.max(1, last - first)

  const maximum = Math.max(
    1,
    ...points.flatMap(point => [point.ideal, point.actual ?? 0]),
  )

  const x = (point: BurndownPoint) =>
    42 + 620 * (new Date(point.at).getTime() - first) / duration

  const y = (value: number) =>
    200 - 176 * value / maximum

  const ideal = points
    .map(point => `${x(point)},${y(point.ideal)}`)
    .join(' ')

  const actual = points.filter(
    point => point.actual !== null,
  )

  return (
    <section className={panel + ' space-y-3'}>
      <h3 className="font-semibold">Sprint burndown</h3>

      {!historyAvailable && (
        <p className="text-sm opacity-80">
          Historical events are incomplete. Only known actual
          values are shown.
        </p>
      )}

      <div className="overflow-x-auto">
        <svg
          role="img"
          aria-label="Sprint burndown chart"
          viewBox="0 0 720 240"
          className="min-w-[440px] w-full"
        >
          {[0, 0.25, 0.5, 0.75, 1].map(fraction => (
            <g key={fraction}>
              <line
                x1={42}
                x2={662}
                y1={y(maximum * fraction)}
                y2={y(maximum * fraction)}
                stroke="currentColor"
                opacity={0.12}
              />
              <text
                x={35}
                y={y(maximum * fraction) + 4}
                textAnchor="end"
                fill="currentColor"
                fontSize={11}
              >
                {Math.round(maximum * fraction)}
              </text>
            </g>
          ))}

          <polyline
            points={ideal}
            fill="none"
            stroke="#8095ed"
            strokeWidth={1.25}
            strokeDasharray="6 5"
          />

          {historyAvailable && actual.length > 1 && (
            <polyline
              points={actual.map(point =>
                `${x(point)},${y(point.actual!)}`,
              ).join(' ')}
              fill="none"
              stroke="#8271e8"
              strokeWidth={2}
              strokeLinejoin="round"
            />
          )}

          {actual.map(point => (
            <circle
              key={point.at}
              cx={x(point)}
              cy={y(point.actual!)}
              r={2.5}
              fill="#8271e8"
            >
              <title>
                {dateLabel(point.at)}: {point.actual} remaining
              </title>
            </circle>
          ))}

          <text x={42} y={224} fill="currentColor" fontSize={11}>
            {dateLabel(points[0].at)}
          </text>

          <text
            x={662}
            y={224}
            fill="currentColor"
            fontSize={11}
            textAnchor="end"
          >
            {dateLabel(points[points.length - 1].at)}
          </text>
        </svg>
      </div>

      <div className="flex flex-wrap gap-4 text-xs">
        <span>Gray dashed — Ideal remaining</span>
        <span className="text-violet-400">Violet — Actual remaining</span>
      </div>

      <p className="text-xs opacity-70">
        Remaining parent tasks. Future actual values are not estimated.
      </p>
    </section>
  )
}

function VelocityChart({ points }: { points: VelocityPoint[] }) {
  const maximum = Math.max(
    1,
    ...points.flatMap(point => [
      point.plannedTasks,
      point.completedTasks,
    ]),
  )

  return (
    <section className={panel + ' space-y-4'}>
      <h3 className="font-semibold">Sprint velocity</h3>

      {!points.length && (
        <p className="text-sm opacity-70">
          Complete a sprint to see velocity.
        </p>
      )}

      {points.map(point => (
        <div key={point.sprintId} className="space-y-1">
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <span className="break-all">{point.name}</span>
            <span>
              {point.completedTasks}/{point.plannedTasks} tasks
            </span>
          </div>

          <div className="relative h-2 overflow-hidden rounded bg-current/10">
            <div
              className="absolute h-full rounded bg-slate-400/60"
              style={{
                width: point.plannedTasks * 100 / maximum + '%',
              }}
            />
            <div
              className="absolute h-full rounded bg-violet-500"
              style={{
                width: point.completedTasks * 100 / maximum + '%',
              }}
            />
          </div>
        </div>
      ))}

      <p className="text-xs opacity-70">
        Completed parent tasks across the latest 10 completed sprints.
        Gray represents planned tasks.
      </p>
    </section>
  )
}

export default function SprintWorkspace({
  organizationId,
  projectId,
  canManage,
}: Props) {
  const client = useApolloClient()

  const [sprintId, setSprintId] = useState('')
  const [page, setPage] = useState(0)
  const [form, setForm] = useState<{
    sprint: Sprint | null
  } | null>(null)

  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [confirmComplete, setConfirmComplete] = useState(false)

  const inFlight = useRef(false)

  const scope = { organizationId, projectId }

  const { data, loading, error: queryError, refetch } = useQuery<{
    sprintWorkspace: Workspace
  }>(SPRINT_WORKSPACE, {
    variables: {
      input: {
        ...scope,
        page,
        ...(sprintId ? { sprintId } : {}),
      },
    },
    fetchPolicy: 'no-cache',
    notifyOnNetworkStatusChange: true,
  })

  async function execute(
    mutation: typeof CREATE_SPRINT,
    input: object,
    success: string,
  ) {
    if (inFlight.current) return

    inFlight.current = true
    setBusy(true)
    setError('')
    setNotice('')

    try {
      await client.mutate({
        mutation,
        variables: { input },
        fetchPolicy: 'no-cache',
      })

      setForm(null)
      setConfirmComplete(false)
      setNotice(success)

      try {
        await refetch()
      } catch {
        setError('Change saved, but refresh failed. Reload the sprint board.')
      }
    } catch {
      setError(
        'Sprint operation failed. Refresh the board and try again.',
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  if (queryError) {
    return (
      <section className={panel + ' mt-5 space-y-3'}>
        <p role="alert">Unable to load sprint workspace.</p>
        <button
          className={button}
          type="button"
          onClick={() => { void refetch().catch(() => undefined) }}
        >
          Retry
        </button>
      </section>
    )
  }

  if (
    loading ||
    !data ||
    data.sprintWorkspace.projectId !== projectId ||
    (
      sprintId &&
      data.sprintWorkspace.selectedSprint?.id !== sprintId
    )
  ) {
    return <p className="mt-5" role="status">Loading sprint board…</p>
  }

  const workspace = data.sprintWorkspace
  const selected = workspace.selectedSprint
  const allowed = canManage && workspace.canManage
  const planned = selected?.status === 'PLANNED'

  const options = selected &&
    !workspace.sprints.some(sprint => sprint.id === selected.id)
    ? [selected, ...workspace.sprints]
    : workspace.sprints

  const ref = {
    ...scope,
    sprintId: selected?.id ?? '',
  }

  return (
    <section data-tf-plan="sprint" className="mt-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Sprint management</h2>
          <p className="text-sm opacity-70">
            Plan work, manage sprint scope and monitor delivery.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            className={button}
            type="button"
            disabled={busy}
            onClick={() => { void refetch().catch(() => undefined) }}
          >
            Refresh board
          </button>

          {allowed && (
            <button data-tf-plan="primary"
              className={button}
              type="button"
              disabled={busy}
              onClick={() => setForm({ sprint: null })}
            >
              New sprint
            </button>
          )}
        </div>
      </div>

      {!allowed && <p className="text-sm">Read-only sprint management</p>}

      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}

      <div className={panel + ' space-y-3'}>
        <label className="block max-w-lg space-y-1">
          <span>Select sprint</span>
          <select
            className={inputClass + ' cursor-pointer'}
            disabled={busy}
            value={selected?.id ?? ''}
            onChange={event => {
              setSprintId(event.target.value)
              setForm(null)
              setConfirmComplete(false)
              setNotice('')
              setError('')
            }}
          >
            {!options.length && (
              <option value="">No sprints available</option>
            )}

            {options.map(sprint => (
              <option key={sprint.id} value={sprint.id}>
                {sprint.name} — {sprint.status}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-3">
          <button
            className={button}
            type="button"
            disabled={busy || page === 0}
            onClick={() => {
              setPage(value => value - 1)
              setSprintId('')
              setForm(null)
              setConfirmComplete(false)
            }}
          >
            Previous
          </button>

          <span className="text-sm">Page {page + 1}</span>

          <button
            className={button}
            type="button"
            disabled={busy || !workspace.hasMore || page >= 1000}
            onClick={() => {
              setPage(value => value + 1)
              setSprintId('')
              setForm(null)
              setConfirmComplete(false)
            }}
          >
            Next
          </button>
        </div>
      </div>

      {allowed && form && (
        <SprintForm
          key={form.sprint?.id ?? 'create'}
          sprint={form.sprint}
          busy={busy}
          onCancel={() => setForm(null)}
          onSubmit={async details => {
            if (form.sprint) {
              await execute(
                UPDATE_SPRINT,
                {
                  ...scope,
                  ...details,
                  sprintId: form.sprint.id,
                  expectedUpdatedAt: form.sprint.updatedAt,
                },
                'Sprint updated successfully.',
              )
            } else {
              await execute(
                CREATE_SPRINT,
                { ...scope, ...details },
                'Sprint created successfully.',
              )
            }
          }}
        />
      )}

      {selected && (
        <>
          <section className={panel + ' space-y-4'}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-xl font-semibold break-all">
                {selected.name}
              </h3>
              <span className="rounded-full bg-current/10 px-3 py-1 text-xs">
                {selected.status}
              </span>
            </div>

            {selected.goal && (
              <p className="whitespace-pre-wrap break-words">
                {selected.goal}
              </p>
            )}

            <p className="text-sm opacity-70">
              {dateLabel(selected.startDate)} – {dateLabel(selected.endDate)}
              {' · UTC'}
            </p>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ['Total tasks', workspace.totalTasks],
                ['Completed', workspace.completedTasks],
                ['Remaining', workspace.totalTasks - workspace.completedTasks],
                ['Progress', workspace.progress + '%'],
              ].map(([label, value]) => (
                <div key={label} className={panel}>
                  <p className="text-xs opacity-70">{label}</p>
                  <p className="text-2xl font-semibold">{value}</p>
                </div>
              ))}
            </div>

            <div
              role="progressbar"
              aria-label="Sprint progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={workspace.progress}
              className="h-2 overflow-hidden rounded bg-current/10"
            >
              <div
                className="h-full rounded bg-sky-500"
                style={{ width: workspace.progress + '%' }}
              />
            </div>

            {allowed && planned && (
              <div className="flex flex-wrap gap-2">
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  onClick={() => setForm({ sprint: selected })}
                >
                  Edit sprint
                </button>

                <button
                  className={button}
                  type="button"
                  disabled={busy || Boolean(workspace.activeSprintId)}
                  onClick={() => void execute(
                    START_SPRINT, ref, 'Sprint started successfully.',
                  )}
                >
                  Start sprint
                </button>
              </div>
            )}

            {allowed && selected.status === 'ACTIVE' && (
              <div className="space-y-2">
                {!confirmComplete ? (
                  <button
                    className={button}
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmComplete(true)}
                  >
                    Complete sprint
                  </button>
                ) : (
                  <>
                    <p>
                      Unfinished tasks will return to the backlog.
                      Sprint history will be preserved.
                    </p>

                    <div className="flex flex-wrap gap-2">
                      <button
                        className={button}
                        type="button"
                        disabled={busy}
                        onClick={() => void execute(
                          COMPLETE_SPRINT,
                          ref,
                          'Sprint completed successfully.',
                        )}
                      >
                        Confirm completion
                      </button>

                      <button
                        className={button}
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmComplete(false)}
                      >
                        Cancel completion
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-lg font-semibold">Sprint board</h3>

            <p className="text-sm opacity-70">
              {selected.status === 'COMPLETED'
                ? 'Historical snapshot of the completed sprint.'
                : 'Use List view to update task status. Refresh this board to see changes.'}
            </p>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {columns.map(column => {
                const tasks = workspace.board.filter(
                  task => task.status === column.status,
                )

                return (
                  <section key={column.status} className={panel + ' space-y-3'}>
                    <h4 className="text-sm font-semibold">
                      {column.label} ({tasks.length})
                    </h4>

                    {!tasks.length && (
                      <p className="text-xs opacity-60">No tasks</p>
                    )}

                    {tasks.map(task => (
                      <article
                        key={task.taskId}
                        className="rounded-lg border border-current/10 p-3"
                      >
                        <p className="break-words text-sm">{task.title}</p>

                        {allowed && planned && (
                          <button
                            className={button + ' mt-2'}
                            type="button"
                            disabled={busy}
                            aria-label={'Remove ' + task.title}
                            onClick={() => void execute(
                              REMOVE_SPRINT_TASK,
                              { ...ref, taskId: task.taskId },
                              'Task returned to backlog.',
                            )}
                          >
                            Remove
                          </button>
                        )}
                      </article>
                    ))}
                  </section>
                )
              })}
            </div>
          </section>

          <BurndownChart
            points={workspace.burndown}
            historyAvailable={workspace.burndownHistoryAvailable}
          />
        </>
      )}

      <section data-tf-plan="backlog" className={panel + ' space-y-3'}>
        <h3 className="text-lg font-semibold">
          Product backlog ({workspace.backlog.length})
        </h3>

        {!workspace.backlog.length && (
          <p className="text-sm opacity-70">No backlog tasks.</p>
        )}

        <div className="max-h-96 space-y-2 overflow-y-auto">
          {workspace.backlog.map(task => (
            <article
              key={task.taskId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-current/10 p-3"
            >
              <div className="min-w-0">
                <p className="break-words text-sm">{task.title}</p>
                <p data-tf-backlog-status={task.status} className="text-xs opacity-60">{task.status.replaceAll('_', ' ').toLowerCase()}</p>
              </div>

              {allowed && planned && (
                <button
                  className={button}
                  type="button"
                  disabled={busy}
                  aria-label={'Add ' + task.title + ' to sprint'}
                  onClick={() => void execute(
                    ADD_SPRINT_TASK,
                    { ...ref, taskId: task.taskId },
                    'Task added to sprint.',
                  )}
                >
                  Add to sprint
                </button>
              )}
            </article>
          ))}
        </div>
      </section>

      <VelocityChart points={workspace.velocity} />
    </section>
  )
}
