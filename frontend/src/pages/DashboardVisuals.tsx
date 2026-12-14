import { useId } from 'react'
import { DirectoryAvatar } from '../components/DirectoryAvatar'
import type { AvatarDirectory } from '../components/avatar-directory'
import './DashboardVisuals.css'

type StatusItem = {
  status: string
  count: number
}

type WorkloadItem = {
  userId: string
  name: string | null
  assigned: number
  completed: number
  overdue: number
}

type ActivityItem = {
  taskId: string
  type: string
  actorName: string | null
  actorId?: string | null
  createdAt: string
}

const STATUS_META: Record<
  string,
  { label: string; color: string }
> = {
  TODO: {
    label: 'To do',
    color: 'var(--chart-todo)',
  },
  IN_PROGRESS: {
    label: 'In progress',
    color: 'var(--chart-progress)',
  },
  IN_REVIEW: {
    label: 'In review',
    color: 'var(--chart-review)',
  },
  DONE: {
    label: 'Completed',
    color: 'var(--chart-done)',
  },
}

function statusMeta(status: string) {
  return STATUS_META[status] ?? {
    label: status.replaceAll('_', ' ').toLowerCase(),
    color: 'var(--app-muted)',
  }
}

function clampPercent(value: number) {
  return Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : 0
}

export function TaskStatusDonut({
  items,
}: {
  items: StatusItem[]
}) {
  const total = items.reduce(
    (sum, item) => sum + item.count,
    0,
  )

  const segments = items.reduce<
    Array<StatusItem & {
      offset: number
      percent: number
    }>
  >((result, item) => {
    const previous = result.at(-1)

    const offset = previous
      ? previous.offset + previous.percent
      : 0

    result.push({
      ...item,
      offset,
      percent: total > 0
        ? item.count / total * 100
        : 0,
    })

    return result
  }, [])

  return (
    <div className="tf-donut-layout">

      <div className="tf-chart-ring">

        <svg
          viewBox="0 0 120 120"
          role="img"
          aria-label={
            `Task distribution: ${total} total tasks. ` +
            items.map(item =>
              `${statusMeta(item.status).label}: ${item.count}`
            ).join(', ')
          }
        >
          <circle
            className="tf-chart-track"
            cx="60"
            cy="60"
            r="48"
            fill="none"
            strokeWidth="10"
          />

          {segments
            .filter(item => item.count > 0)
            .map(item => (
              <circle
                key={item.status}
                className="tf-donut-segment"
                cx="60"
                cy="60"
                r="48"
                pathLength="100"
                fill="none"
                stroke={statusMeta(item.status).color}
                strokeWidth="10"
                strokeDasharray={
                  `${item.percent} ${100 - item.percent}`
                }
                strokeDashoffset={-item.offset}
                transform="rotate(-90 60 60)"
              />
            ))}
        </svg>

        <div
          className="tf-chart-center"
          aria-hidden="true"
        >
          <strong>{total}</strong>
          <span>Total tasks</span>
        </div>

      </div>

      <div className="tf-chart-legend">

        {items.map(item => (
          <div
            className="tf-chart-legend-row"
            key={item.status}
          >
            <span
              className="tf-chart-dot"
              style={{
                background: statusMeta(item.status).color,
              }}
            />

            <span>
              {statusMeta(item.status).label}
            </span>

            <strong>{item.count}</strong>
          </div>
        ))}

        {total === 0 && (
          <p className="tf-chart-empty">
            No tasks to display
          </p>
        )}

      </div>

    </div>
  )
}

export function CompletionRing({
  percent,
  label = 'Project progress',
}: {
  percent: number
  label?: string
}) {
  const value = clampPercent(percent)
  const gradientId = useId()

  return (
    <div className="tf-chart-ring tf-completion-ring">

      <svg
        viewBox="0 0 120 120"
        role="img"
        aria-label={label + ': ' + value + '%'}
      >
        <defs>
          <linearGradient id={gradientId}
            x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--app-accent)" />
            <stop offset="100%" stopColor="var(--chart-progress)" />
          </linearGradient>
        </defs>

        <circle
          className="tf-chart-track"
          cx="60"
          cy="60"
          r="48"
          fill="none"
          strokeWidth="8"
        />

        {value > 0 && (
          <circle
            className="tf-completion-stroke"
            style={{ stroke: `url(#${gradientId})` }}
            cx="60"
            cy="60"
            r="48"
            pathLength="100"
            fill="none"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${value} ${100 - value}`}
            transform="rotate(-90 60 60)"
          />
        )}
      </svg>

      <div
        className="tf-chart-center"
        aria-hidden="true"
      >
        <strong>{value}%</strong>
        <span>{label}</span>
      </div>

    </div>
  )
}

export function MemberWorkloadBars({
  members,
  directory,
}: {
  members: WorkloadItem[]
  directory?: AvatarDirectory
}) {
  if (!members.length) {
    return (
      <p className="tf-chart-empty">
        No member workload to display
      </p>
    )
  }

  return (
    <div className="tf-workload-list">

      {members.map(member => {
        const name = member.name || 'Unknown member'

        const percent = member.assigned > 0
          ? clampPercent(
              Math.round(
                member.completed / member.assigned * 100
              )
            )
          : 0

        return (
          <div
            key={member.userId}
            className="tf-workload-row"
          >
            <DirectoryAvatar directory={directory} userId={member.userId} name={name} className="tf-workload-avatar" />

            <div className="tf-workload-content">

              <div className="tf-workload-heading">
                <span>{name}</span>

                <strong>
                  {member.completed}/{member.assigned}
                </strong>
              </div>

              {member.assigned > 0 ? (
                <div
                  className="tf-workload-track"
                  role="progressbar"
                  aria-label={name + ' task completion'}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <div
                    className="tf-workload-fill"
                    style={{ width: percent + '%' }}
                  />
                </div>
              ) : (
                <span className="tf-chart-empty">
                  No assigned tasks
                </span>
              )}

              {member.overdue > 0 && (
                <span className="tf-workload-overdue">
                  {member.overdue} overdue
                </span>
              )}

            </div>
          </div>
        )
      })}

    </div>
  )
}

function activityTone(type: string) {
  if (type.includes('DEADLINE')) return 'amber'
  if (type.includes('CREATED')) return 'green'
  if (type.includes('STATUS')) return 'blue'
  if (type.includes('ASSIGN')) return 'violet'
  if (type.includes('DELETED')) return 'rose'

  return 'neutral'
}

export function AnalyticsActivityTimeline({
  activities,
  directory,
}: {
  activities: ActivityItem[]
  directory?: AvatarDirectory
}) {
  if (!activities.length) {
    return (
      <p className="tf-chart-empty">
        No recent activity
      </p>
    )
  }

  return (
    <ul className="tf-activity-timeline">

      {activities.map((activity, index) => {
        const label = activity.type
          .toLowerCase()
          .replaceAll('_', ' ')

        const date = new Date(activity.createdAt)
        const validDate = Number.isFinite(date.getTime())

        return (
          <li
            className="tf-activity-item"
            key={
              activity.taskId + ':' +
              activity.createdAt + ':' +
              activity.type + ':' + index
            }
          >
            <span
              className="tf-activity-marker"
              data-tone={activityTone(activity.type)}
              aria-hidden="true"
            />

            <div className="tf-activity-copy">
              <strong>{label}</strong>

              <span>
                <DirectoryAvatar directory={directory} userId={activity.actorId} name={activity.actorName || 'Unknown actor'} showName />
              </span>
            </div>

            <time
              dateTime={
                validDate ? date.toISOString() : undefined
              }
            >
              {validDate
                ? date.toLocaleString()
                : 'Time unavailable'}
            </time>
          </li>
        )
      })}

    </ul>
  )
}
