import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@apollo/client/react'
import { UPDATE_DRAFT } from './ai-planner.graphql'
import PlannerApproval from './PlannerApproval'
import {
  createRootTask,
  createSubtask,
  removeRootTask,
  hasDependencyCycle,
  validateDocument,
} from './document'
import { PLANNER_LIMITS } from './types'
import type {
  AiPlanningDraft,
  PlannerDocument,
  PlannerSubtask,
  TaskPriority,
} from './types'

const buttonClass =
  'cursor-pointer rounded-lg border border-[var(--app-border)] px-3 py-2 text-xs font-medium transition hover:bg-[var(--app-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40'

const inputClass =
  'w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--app-focus)]'

const priorityStyles: Record<TaskPriority, string> = {
  LOW: 'bg-emerald-500/15 text-[var(--planner-priority-low)]',
  MEDIUM: 'bg-sky-500/15 text-[var(--planner-priority-medium)]',
  HIGH: 'bg-amber-500/15 text-[var(--planner-priority-high)]',
  URGENT: 'bg-rose-500/15 text-[var(--planner-priority-urgent)]',
}

function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <span
      className={`inline-flex shrink-0 rounded-md px-2 py-1 text-[10px] font-bold tracking-wide ${priorityStyles[priority]}`}
    >
      {priority}
    </span>
  )
}

type TaskFieldsProps = {
  task: PlannerSubtask
  disabled: boolean
  checklistCount: number
  onChange: (task: PlannerSubtask) => void
}

function TaskFields({
  task,
  disabled,
  checklistCount,
  onChange,
}: TaskFieldsProps) {
  function patch(value: Partial<PlannerSubtask>) {
    onChange({ ...task, ...value })
  }

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <label className="block space-y-1">
        <span className="text-xs font-medium">Title</span>
        <input
          value={task.title}
          maxLength={200}
          className={inputClass}
          onChange={(event) => patch({ title: event.target.value })}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-xs font-medium">Description</span>
        <textarea
          rows={3}
          maxLength={5000}
          value={task.description ?? ''}
          className={inputClass}
          onChange={(event) =>
            patch({ description: event.target.value || null })
          }
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-xs font-medium">Priority</span>
          <select
            value={task.priority}
            className={`${inputClass} cursor-pointer disabled:cursor-not-allowed`}
            onChange={(event) =>
              patch({ priority: event.target.value as TaskPriority })
            }
          >
            {['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map((priority) => (
              <option key={priority} value={priority}>{priority}</option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium">Due date (UTC)</span>
          <input
            type="date"
            value={task.dueDate?.slice(0, 10) ?? ''}
            className={inputClass}
            onChange={(event) =>
              patch({
                dueDate: event.target.value
                  ? new Date(`${event.target.value}T00:00:00.000Z`).toISOString()
                  : null,
              })
            }
          />
        </label>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-medium">Checklist</h4>

        {task.checklist.map((item, index) => (
          <div key={index} className="flex items-start gap-2">
            <input
              aria-label={`Checklist item ${index + 1}`}
              value={item.content}
              maxLength={500}
              className={inputClass}
              onChange={(event) =>
                patch({
                  checklist: task.checklist.map((old, position) =>
                    position === index
                      ? { content: event.target.value }
                      : old,
                  ),
                })
              }
            />
            <button
              type="button"
              className={`${buttonClass} text-rose-500`}
              onClick={() =>
                patch({
                  checklist: task.checklist.filter(
                    (_, position) => position !== index,
                  ),
                })
              }
            >
              Remove
            </button>
          </div>
        ))}

        <button
          type="button"
          className={buttonClass}
          disabled={
            disabled ||
            task.checklist.length >= PLANNER_LIMITS.checklistItemsPerTask ||
            checklistCount >= PLANNER_LIMITS.totalChecklistItems
          }
          onClick={() =>
            patch({
              checklist: [...task.checklist, { content: '' }],
            })
          }
        >
          + Checklist item
        </button>
      </div>
    </fieldset>
  )
}

type EditorProps = {
  generationLocked?: boolean
  onApprovalStarted?: () => void
  onEditorStateChange?: (id: string, dirty: boolean, busy: boolean) => void
  draft: AiPlanningDraft
  onDraftChanged: () => Promise<unknown>
}

function DocumentEditor({
  draft,
  initialDocument,
  onDraftChanged,
  onEditorStateChange,
  generationLocked = false,
  onApprovalStarted,
}: EditorProps & { initialDocument: PlannerDocument }) {
  const [document, setDocument] = useState(initialDocument)
  const [expandedTasks, setExpandedTasks] = useState<string[]>(
    () => initialDocument.tasks.slice(0, 1).map((task) => task.ref),
  )

  const [expandedSubtasks, setExpandedSubtasks] = useState<string[]>([])

  function toggleSubtask(ref: string) {
    setExpandedSubtasks((current) =>
      current.includes(ref)
        ? current.filter((item) => item !== ref)
        : [...current, ref],
    )
  }

  function toggleTask(ref: string) {
    setExpandedTasks((current) =>
      current.includes(ref)
        ? current.filter((item) => item !== ref)
        : [...current, ref],
    )
  }
  const [baseVersion, setBaseVersion] = useState(draft.currentVersion)
  const [baseline, setBaseline] = useState(JSON.stringify(initialDocument))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [approvalLocked, setApprovalLocked] = useState(false)
  const [taskRef, setTaskRef] = useState('')
  const [blockingRef, setBlockingRef] = useState('')

  const locked = useRef(false)

  const [updateDraft] = useMutation<{
    updateAiPlanningDraft: AiPlanningDraft
  }>(UPDATE_DRAFT)

  const serialized = JSON.stringify(document)
  const dirty = serialized !== baseline
  const stale = draft.currentVersion !== baseVersion
  const readOnly = draft.status !== 'DRAFT'
  const disabled = busy || stale || readOnly || approvalLocked || generationLocked

  useEffect(() => {
    onEditorStateChange?.(
      draft.id,
      dirty,
      busy || stale || (approvalLocked && !readOnly),
    )
  }, [draft.id, dirty, busy, stale, approvalLocked, readOnly, onEditorStateChange])

  useEffect(() => {
    return () => onEditorStateChange?.(draft.id, false, false)
  }, [draft.id, onEditorStateChange])

  const subtaskCount = document.tasks.reduce(
    (count, task) => count + task.subtasks.length,
    0,
  )

  const checklistCount = document.tasks.reduce(
    (count, task) =>
      count + task.checklist.length +
      task.subtasks.reduce(
        (total, subtask) => total + subtask.checklist.length,
        0,
      ),
    0,
  )

  function reloadDocument() {
    if (busy || locked.current || approvalLocked) return

    if (dirty && !window.confirm('Discard unsaved changes?')) return

    setDocument(initialDocument)
    setExpandedSubtasks([])
    setExpandedTasks(initialDocument.tasks.slice(0, 1).map((task) => task.ref))
    setBaseline(JSON.stringify(initialDocument))
    setBaseVersion(draft.currentVersion)
    setError('')
    setNotice('')
    setTaskRef('')
    setBlockingRef('')
  }

  function addDependency() {
    if (
      disabled ||
      !taskRef ||
      !blockingRef ||
      taskRef === blockingRef ||
      document.dependencies.length >= PLANNER_LIMITS.rootDependencies
    ) return

    if (
      !document.tasks.some((task) => task.ref === taskRef) ||
      !document.tasks.some((task) => task.ref === blockingRef)
    ) return

    if (
      document.dependencies.some(
        (edge) =>
          edge.taskRef === taskRef &&
          edge.blockingTaskRef === blockingRef,
      )
    ) {
      setError('This dependency already exists.')
      return
    }

    const next = {
      ...document,
      dependencies: [
        ...document.dependencies,
        { taskRef, blockingTaskRef: blockingRef },
      ],
    }

    if (hasDependencyCycle(next)) {
      setError('Circular dependencies are not allowed.')
      return
    }

    setDocument(next)
    setError('')
    setTaskRef('')
    setBlockingRef('')
  }

  async function save() {
    if (locked.current || disabled || !dirty) return

    const validationError = validateDocument(document)

    if (validationError) {
      setError(validationError)
      return
    }

    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')

    try {
      const result = await updateDraft({
        variables: {
          input: {
            organizationId: draft.organizationId,
            draftId: draft.id,
            expectedVersion: baseVersion,
            document: serialized,
          },
        },
      })

      const saved = result.data?.updateAiPlanningDraft

      if (
        !saved ||
        saved.id !== draft.id ||
        saved.organizationId !== draft.organizationId ||
        saved.projectId !== draft.projectId
      ) {
        throw new Error('Invalid save response')
      }

      const savedDocument = JSON.parse(saved.document) as PlannerDocument

      if (validateDocument(savedDocument)) {
        throw new Error('Invalid saved document')
      }

      setDocument(savedDocument)
      setBaseline(JSON.stringify(savedDocument))
      setBaseVersion(saved.currentVersion)
      setNotice(`Saved version ${saved.currentVersion}.`)

      try {
        await onDraftChanged()
      } catch {
        setNotice('Saved successfully. Refresh to synchronize the draft.')
      }
    } catch {
      setError('Could not confirm the save. Refresh the draft before retrying. Your local changes are retained.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  function taskName(ref: string) {
    return document.tasks.find((task) => task.ref === ref)?.title || 'Untitled task'
  }

  return (
    <section
      aria-label="Plan editor"
      className="mt-6 space-y-5 border-t border-[var(--app-border)] pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Review project plan</h3>
        <span className="text-xs text-[var(--app-muted)]">
          {dirty ? 'Unsaved changes' : `Version ${baseVersion}`}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Tasks', document.tasks.length],
          ['Subtasks', subtaskCount],
          ['Checklist', checklistCount],
          ['Dependencies', document.dependencies.length],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border border-[var(--app-border)] p-3"
          >
            <p className="text-xs text-[var(--app-muted)]">{label}</p>
            <p className="mt-1 text-xl font-semibold">{value}</p>
          </div>
        ))}
      </div>

      {stale && (
        <div role="alert" className="space-y-3 text-sm">
          <p className="text-amber-500">
            A different saved version is available.
            Reload it before making further changes.
          </p>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={reloadDocument}
          >
            Load saved version
          </button>
        </div>
      )}

      {readOnly && (
        <p className="text-sm text-[var(--app-muted)]">
          Approved plans are read-only.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-base font-semibold">Project tasks</h4>
        <div className="flex gap-2">
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
                setExpandedTasks(document.tasks.map((task) => task.ref))
                setExpandedSubtasks(
                  document.tasks.flatMap((task) =>
                    task.subtasks.map((subtask) => subtask.ref),
                  ),
                )
              }}
          >
            Expand all
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
                setExpandedTasks([])
                setExpandedSubtasks([])
              }}
          >
            Collapse all
          </button>
        </div>
      </div>

      {document.tasks.map((task, index) => (
        <article
          key={task.ref}
          className="min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)]"
        >
          <div className="flex flex-wrap items-center gap-2 p-3">
            <button
              type="button"
              aria-expanded={expandedTasks.includes(task.ref)}
              onClick={() => toggleTask(task.ref)}
              className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-lg p-2 text-left transition hover:bg-[var(--app-surface-hover)]"
            >
              <span
                aria-hidden="true"
                className="mt-1 shrink-0 text-[var(--app-muted)]"
              >
                {expandedTasks.includes(task.ref) ? '▾' : '▸'}
              </span>

              <span className="min-w-0 flex-1">
                <span className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--app-muted)]">
                  Task {String(index + 1).padStart(2, '0')}
                </span>
                <span className="mt-1 block break-words text-sm font-semibold">
                  {task.title || 'Untitled task'}
                </span>
                <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--app-muted)]">
                  <span>{task.subtasks.length} subtasks</span>
                  <span>{task.checklist.length} checklist items</span>
                  {task.dueDate && <span>Due {task.dueDate.slice(0, 10)} UTC</span>}
                </span>
              </span>
              <PriorityBadge priority={task.priority} />
            </button>
            {!readOnly && (
              <button
                type="button"
                disabled={disabled}
                className={`${buttonClass} text-rose-500`}
                onClick={() => {
                  setDocument((old) => removeRootTask(old, task.ref))
                  setExpandedTasks((current) =>
                    current.filter((ref) => ref !== task.ref),
                  )
                  setTaskRef('')
                  setBlockingRef('')
                }}
              >
                Remove task
              </button>
            )}
          </div>

          <div
            hidden={!expandedTasks.includes(task.ref)}
            className="space-y-4 border-t border-[var(--app-border)] p-4"
          >
          <TaskFields
            task={task}
            disabled={disabled}
            checklistCount={checklistCount}
            onChange={(updated) =>
              setDocument((old) => ({
                ...old,
                tasks: old.tasks.map((item) =>
                  item.ref === task.ref
                    ? { ...item, ...updated }
                    : item,
                ),
              }))
            }
          />

          <div className="space-y-3 border-l-2 border-[var(--app-accent)] pl-4">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-semibold">Subtasks</h4>
              <span className="rounded-md bg-[var(--app-accent-surface)] px-2 py-0.5 text-xs text-[var(--app-accent)]">
                {task.subtasks.length}
              </span>
            </div>

            {task.subtasks.length === 0 && (
              <p className="text-xs text-[var(--app-muted)]">
                No subtasks in this task.
              </p>
            )}

            {task.subtasks.map((subtask, subIndex) => (
              <div
                key={subtask.ref}
                className="space-y-3 rounded-xl border border-[var(--app-border)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    aria-expanded={expandedSubtasks.includes(subtask.ref)}
                    onClick={() => toggleSubtask(subtask.ref)}
                    className="min-w-0 flex-1 cursor-pointer rounded-lg p-2 text-left transition hover:bg-[var(--app-surface-hover)]"
                  >
                    <span className="block text-xs font-medium text-[var(--app-muted)]">
                      <span aria-hidden="true" className="mr-2">
                        {expandedSubtasks.includes(subtask.ref) ? '▾' : '▸'}
                      </span>
                      Subtask {subIndex + 1}
                    </span>
                    <span className="mt-1 block break-words text-sm font-semibold">
                      {subtask.title || 'Untitled subtask'}
                    </span>
                    <div className="mt-1">
                      <PriorityBadge priority={subtask.priority} />
                      <span className="ml-2 text-xs text-[var(--app-muted)]">
                        {subtask.checklist.length} checklist items
                      </span>
                    </div>
                  </button>

                  {!readOnly && (
                    <button
                      type="button"
                      disabled={disabled}
                      className={`${buttonClass} text-rose-500`}
                      onClick={() =>
                        setDocument((old) => ({
                          ...old,
                          tasks: old.tasks.map((item) =>
                            item.ref === task.ref
                              ? {
                                  ...item,
                                  subtasks: item.subtasks.filter(
                                    (sub) => sub.ref !== subtask.ref,
                                  ),
                                }
                              : item,
                          ),
                        }))
                      }
                    >
                      Remove subtask
                    </button>
                  )}
                </div>

                <div
                  hidden={!expandedSubtasks.includes(subtask.ref)}
                  className="border-t border-[var(--app-border)] pt-3"
                >
                <TaskFields
                  task={subtask}
                  disabled={disabled}
                  checklistCount={checklistCount}
                  onChange={(updated) =>
                    setDocument((old) => ({
                      ...old,
                      tasks: old.tasks.map((item) =>
                        item.ref === task.ref
                          ? {
                              ...item,
                              subtasks: item.subtasks.map((sub) =>
                                sub.ref === subtask.ref ? updated : sub,
                              ),
                            }
                          : item,
                      ),
                    }))
                  }
                />
                </div>
              </div>
            ))}

            {!readOnly && (
              <button
                type="button"
                className={buttonClass}
                disabled={
                  disabled ||
                  task.subtasks.length >= PLANNER_LIMITS.subtasksPerRoot ||
                  subtaskCount >= PLANNER_LIMITS.totalSubtasks
                }
                onClick={() => {
                  const subtask = createSubtask()
                  setExpandedSubtasks((current) => [...current, subtask.ref])
                  setDocument((old) => ({
                    ...old,
                    tasks: old.tasks.map((item) =>
                      item.ref === task.ref
                        ? { ...item, subtasks: [...item.subtasks, subtask] }
                        : item,
                    ),
                  }))
                }}
              >
                + Add subtask
              </button>
            )}
          </div>
          </div>
        </article>
      ))}

      {!readOnly && (
        <button
          type="button"
          className={buttonClass}
          disabled={disabled || document.tasks.length >= PLANNER_LIMITS.rootTasks}
          onClick={() => {
            const task = createRootTask()
            setExpandedTasks((current) => [...current, task.ref])
            setDocument((old) => ({
              ...old,
              tasks: [...old.tasks, task],
            }))
          }}
        >
          + Add task
        </button>
      )}

      <section className="space-y-3 rounded-xl border border-[var(--app-border)] p-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-base font-semibold">Task dependencies</h4>
          <span className="rounded-md bg-[var(--app-accent-surface)] px-2 py-1 text-xs text-[var(--app-accent)]">
            {document.dependencies.length} linked
          </span>
        </div>

        {document.dependencies.length === 0 && (
          <p className="rounded-lg border border-dashed border-[var(--app-border)] p-3 text-xs text-[var(--app-muted)]">
            No dependencies added. Tasks can start independently.
          </p>
        )}

        <p className="text-xs text-[var(--app-muted)]">
          A dependent task requires its blocking task to finish first.
        </p>

        {document.dependencies.map((edge) => (
          <div
            key={`${edge.taskRef}:${edge.blockingTaskRef}`}
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-3 text-sm"
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--app-muted)]">
                  Finish first
                </p>
                <p className="break-words font-medium">
                  {taskName(edge.blockingTaskRef)}
                </p>
              </div>

              <span aria-label="before" className="text-lg text-[var(--app-accent)]">
                →
              </span>

              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--app-muted)]">
                  Then start
                </p>
                <p className="break-words font-medium">
                  {taskName(edge.taskRef)}
                </p>
              </div>
            </div>

            {!readOnly && (
              <button
                type="button"
                className={`${buttonClass} text-rose-500`}
                disabled={disabled}
                onClick={() =>
                  setDocument((old) => ({
                    ...old,
                    dependencies: old.dependencies.filter(
                      (item) =>
                        item.taskRef !== edge.taskRef ||
                        item.blockingTaskRef !== edge.blockingTaskRef,
                    ),
                  }))
                }
              >
                Remove dependency
              </button>
            )}
          </div>
        ))}

        {!readOnly && (
          <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs">Dependent task</span>
              <select
                className={`${inputClass} cursor-pointer disabled:cursor-not-allowed`}
                value={taskRef}
                onChange={(event) => setTaskRef(event.target.value)}
              >
                <option value="">Select task</option>
                {document.tasks.map((task) => (
                  <option key={task.ref} value={task.ref}>
                    {task.title || 'Untitled task'}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs">Blocking task</span>
              <select
                className={`${inputClass} cursor-pointer disabled:cursor-not-allowed`}
                value={blockingRef}
                onChange={(event) => setBlockingRef(event.target.value)}
              >
                <option value="">Select prerequisite</option>
                {document.tasks.filter((task) => task.ref !== taskRef).map((task) => (
                  <option key={task.ref} value={task.ref}>
                    {task.title || 'Untitled task'}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              className={buttonClass}
              disabled={
                disabled ||
                !taskRef ||
                !blockingRef ||
                taskRef === blockingRef ||
                document.dependencies.length >= PLANNER_LIMITS.rootDependencies
              }
              onClick={addDependency}
            >
              Add dependency
            </button>
          </fieldset>
        )}
      </section>

      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
      {notice && <p role="status" className="text-sm text-[var(--app-accent)]">{notice}</p>}

      {!readOnly && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-3 shadow-[var(--app-shadow)]">
          <span className="mr-auto text-xs font-medium text-[var(--app-muted)]">
            {dirty ? 'Changes not saved' : `Saved plan · V${baseVersion}`}
          </span>
          <button
            type="button"
            disabled={disabled || !dirty}
            data-tf-planner-primary="true"
onClick={() => void save()}
            className={`${buttonClass} border-transparent bg-[var(--app-accent)] font-semibold text-[var(--app-bg)] hover:opacity-90`}
          >
            {busy ? 'Saving…' : 'Save plan changes'}
          </button>

          <button
            type="button"
            disabled={busy || approvalLocked || (!dirty && !stale)}
            onClick={reloadDocument}
            className={buttonClass}
          >
            Discard changes
          </button>
        </div>
      )}

      <PlannerApproval
        key={`${draft.id}:${draft.currentVersion}:${dirty}`}
        draft={draft}
        disabled={disabled || dirty || Boolean(validateDocument(document))}
        taskCount={document.tasks.length}
        onApprovalLock={(value) => {
          setApprovalLocked(value)
          if (value) onApprovalStarted?.()
        }}
        onDraftChanged={onDraftChanged}
      />
    </section>
  )
}

export default function PlannerEditor(props: EditorProps) {
  let document: PlannerDocument

  try {
    document = JSON.parse(props.draft.document) as PlannerDocument

    if (validateDocument(document)) {
      throw new Error('Invalid document')
    }
  } catch {
    return (
      <p role="alert" className="mt-4 text-sm text-rose-500">
        The saved plan could not be loaded safely.
      </p>
    )
  }

  return <DocumentEditor {...props} initialDocument={document} />
}
