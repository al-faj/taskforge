import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import './KanbanBoard.css'

export type KanbanStatus =
  | 'TODO'
  | 'IN_PROGRESS'
  | 'IN_REVIEW'
  | 'DONE'

type KanbanTask = {
  id: string
  title: string
  status: KanbanStatus
  priority: string
  description?: string | null
  dueDate?: string | null
}

type Props<T extends KanbanTask> = {
  tasks: readonly T[]
  busy: boolean
  canMove: (task: T, status: KanbanStatus) => boolean
  onMove: (task: T, status: KanbanStatus) => void
  onOpen: (task: T) => void
  renderAssignee?: (task: T) => ReactNode
}

const columns: {
  status: KanbanStatus
  label: string
  color: string
}[] = [
  { status: 'TODO', label: 'To do', color: 'todo' },
  { status: 'IN_PROGRESS', label: 'In progress', color: 'progress' },
  { status: 'IN_REVIEW', label: 'In review', color: 'review' },
  { status: 'DONE', label: 'Done', color: 'done' },
]

function actionLabel(from: KanbanStatus, to: KanbanStatus) {
  if (from === 'IN_REVIEW' && to === 'DONE') return 'Approve'
  if (from === 'IN_REVIEW' && to === 'IN_PROGRESS') return 'Request changes'

  return columns.find(column => column.status === to)?.label ?? to
}

export default function KanbanBoard<T extends KanbanTask>({
  tasks,
  busy,
  canMove,
  onMove,
  onOpen,
  renderAssignee,
}: Props<T>) {
  const draggedId = useRef<string | null>(null)

  const [activeId, setActiveId] = useState<string | null>(null)
  const [target, setTarget] = useState<KanbanStatus | null>(null)

  function clearDrag() {
    draggedId.current = null
    setActiveId(null)
    setTarget(null)
  }

  function allowed(task: T, status: KanbanStatus) {
    return !busy &&
      task.status !== status &&
      canMove(task, status)
  }

  function startDrag(event: DragEvent<HTMLElement>, task: T) {
    if (!columns.some(column => allowed(task, column.status))) {
      event.preventDefault()
      return
    }

    draggedId.current = task.id
    setActiveId(task.id)

    // Only use the internally tracked task identifier.
    // Do not trust identifiers supplied by external drag payloads.
    event.dataTransfer.setData('text/plain', 'TaskForge task')
    event.dataTransfer.effectAllowed = 'move'
  }

  function getDraggedTask() {
    return tasks.find(task => task.id === draggedId.current)
  }

  function dragOver(
    event: DragEvent<HTMLElement>,
    status: KanbanStatus,
  ) {
    const task = getDraggedTask()

    if (!task || !allowed(task, status)) return

    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setTarget(status)
  }

  function drop(
    event: DragEvent<HTMLElement>,
    status: KanbanStatus,
  ) {
    event.preventDefault()

    const task = getDraggedTask()

    clearDrag()

    if (!task || !allowed(task, status)) return

    onMove(task, status)
  }

  return (
    <div className="kanban-wrapper">
      <p className="kanban-instructions">
        Drag tasks between permitted columns, or use their status controls.
        Counts reflect the tasks currently displayed.
      </p>

      <div className="kanban-board">
        {columns.map(column => {
          const items = tasks.filter(
            task => task.status === column.status,
          )

          return (
            <section
              key={column.status}
              aria-label={column.label}
              className={
                `kanban-column${target === column.status ? ' is-target' : ''}`
              }
              onDragOver={event => dragOver(event, column.status)}
              onDrop={event => drop(event, column.status)}
              onDragLeave={event => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                ) {
                  setTarget(current =>
                    current === column.status ? null : current,
                  )
                }
              }}
            >
              <header className="kanban-column-header">
                <span
                  aria-hidden="true"
                  className={`kanban-dot ${column.color}`}
                />

                <h3>{column.label}</h3>

                <span className="kanban-count">
                  {items.length}
                </span>
              </header>

              <div className="kanban-column-body">
                {!items.length && (
                  <p className="kanban-empty">No tasks</p>
                )}

                {items.map(task => {
                  const destinations = columns.filter(
                    item => allowed(task, item.status),
                  )

                  const movable = destinations.length > 0

                  return (
                    <article
                      key={task.id}
                      aria-label={task.title}
                      className={
                        `kanban-card${activeId === task.id ? ' is-dragging' : ''}`
                      }
                      draggable={movable}
                      onDragStart={event => startDrag(event, task)}
                      onDragEnd={clearDrag}
                    >
                      <span
                        className={
                          `kanban-priority ${task.priority.toLowerCase()}`
                        }
                      >
                        {task.priority}
                      </span>

                      <button
                        type="button"
                        className="kanban-task-title"
                        onClick={() => onOpen(task)}
                      >
                        {task.title}
                      </button>

                      {task.description && (
                        <p className="kanban-description">
                          {task.description}
                        </p>
                      )}

                      {task.dueDate &&
                        !Number.isNaN(Date.parse(task.dueDate)) && (
                        <p className="kanban-due-date">
                          Due {new Date(task.dueDate).toLocaleDateString()}
                        </p>
                      )}

                      {renderAssignee && <div className="text-xs text-zinc-400">{renderAssignee(task)}</div>}

                      {movable && (
                        <select
                          value=""
                          className="kanban-status-select"
                          aria-label={`Move ${task.title}`}
                          onChange={event => {
                            const status = event.target.value as KanbanStatus

                            if (destinations.some(
                              item => item.status === status,
                            )) {
                              onMove(task, status)
                            }
                          }}
                        >
                          <option value="">Change status…</option>

                          {destinations.map(item => (
                            <option
                              key={item.status}
                              value={item.status}
                            >
                              {actionLabel(task.status, item.status)}
                            </option>
                          ))}
                        </select>
                      )}
                    </article>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
