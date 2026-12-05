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
  draft: AiPlanningDraft
  onDraftChanged: () => Promise<unknown>
}

function DocumentEditor({
  draft,
  initialDocument,
  onDraftChanged,
}: EditorProps & { initialDocument: PlannerDocument }) {
  const [document, setDocument] = useState(initialDocument)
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
  const disabled = busy || stale || readOnly || approvalLocked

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

  useEffect(() => {
    if (!dirty) return

    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }

    function protectNavigation(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) return

      const target = event.target

      if (!(target instanceof Element)) return

      const link = target.closest('a[href]')

      if (!(link instanceof HTMLAnchorElement)) return

      if (link.target && link.target !== '_self') return
      if (link.hasAttribute('download')) return

      const destination = new URL(link.href, window.location.href)

      if (
        destination.origin === window.location.origin &&
        destination.pathname === window.location.pathname &&
        destination.search === window.location.search
      ) return

      if (!window.confirm('You have unsaved plan changes. Leave without saving?')) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }

    window.addEventListener('beforeunload', beforeUnload)
    window.document.addEventListener('click', protectNavigation, true)

    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.document.removeEventListener('click', protectNavigation, true)
    }
  }, [dirty])

  function reloadDocument() {
    if (busy || locked.current || approvalLocked) return

    if (dirty && !window.confirm('Discard unsaved changes?')) return

    setDocument(initialDocument)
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

      {document.tasks.map((task, index) => (
        <article
          key={task.ref}
          className="space-y-4 rounded-2xl border border-[var(--app-border)] p-4"
        >
          <div className="flex items-center justify-between gap-3">
            <h4 className="text-sm font-semibold">Task {index + 1}</h4>
            {!readOnly && (
              <button
                type="button"
                disabled={disabled}
                className={`${buttonClass} text-rose-500`}
                onClick={() => {
                  setDocument((old) => removeRootTask(old, task.ref))
                  setTaskRef('')
                  setBlockingRef('')
                }}
              >
                Remove task
              </button>
            )}
          </div>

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

          <div className="space-y-3 border-l-2 border-[var(--app-border)] pl-3">
            <h4 className="text-sm font-medium">Subtasks</h4>

            {task.subtasks.map((subtask, subIndex) => (
              <div
                key={subtask.ref}
                className="space-y-3 rounded-xl border border-[var(--app-border)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    Subtask {subIndex + 1}
                  </span>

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
        </article>
      ))}

      {!readOnly && (
        <button
          type="button"
          className={buttonClass}
          disabled={disabled || document.tasks.length >= PLANNER_LIMITS.rootTasks}
          onClick={() => {
            const task = createRootTask()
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
        <h4 className="text-sm font-semibold">Task dependencies</h4>

        <p className="text-xs text-[var(--app-muted)]">
          A dependent task requires its blocking task to finish first.
        </p>

        {document.dependencies.map((edge) => (
          <div
            key={`${edge.taskRef}:${edge.blockingTaskRef}`}
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span className="break-words">
              {taskName(edge.taskRef)} depends on {taskName(edge.blockingTaskRef)}
            </span>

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
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={disabled || !dirty}
            onClick={() => void save()}
            className={`${buttonClass} text-[var(--app-accent)]`}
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
        onApprovalLock={setApprovalLocked}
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
