import './AiPlannerPremium.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useMutation } from '@apollo/client/react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import PlannerGeneration from '../features/ai-planner/PlannerGeneration'
import PlannerEditor from '../features/ai-planner/PlannerEditor'
import {
  ORGANIZATION_MEMBERS,
  ORGANIZATION_PROJECTS,
  TASK_PROJECT_MEMBERS,
} from './tasks.graphql'
import {
  CREATE_DRAFT,
  LIST_DRAFTS,
  LIST_JOBS,
  GET_USAGE,
} from '../features/ai-planner/ai-planner.graphql'
import type {
  AiPlanningDraft,
  AiPlanningJob,
  AiPlanningUsage,
} from '../features/ai-planner/types'
import {
  PLANNER_LIMITS,
  isActiveJob,
} from '../features/ai-planner/types'
import {
  AI_PLANNER_ENABLED,
} from '../features/ai-planner/feature'

type Project = {
  id: string
  organizationId: string
  name: string
  status: string
}

type Member = {
  role: string
  user: { id: string }
}

const buttonClass =
  'cursor-pointer rounded-xl border border-[var(--app-accent)] px-5 py-3 text-sm font-medium text-[var(--app-accent)] transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40'

const cardClass =
  'min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-4 sm:p-5'

function PlannerWorkspace({
  organizationId,
  project,
}: {
  organizationId: string
  project: Project
}) {
  const [requirements, setRequirements] = useState('')
  const [showRequirements, setShowRequirements] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const [editorStates, setEditorStates] = useState<
    Record<string, { dirty: boolean; busy: boolean }>
  >({})
  const [generationStates, setGenerationStates] = useState<
    Record<string, boolean>
  >({})

  const reportEditorState = useCallback(
    (id: string, dirty: boolean, busy: boolean) => {
      setEditorStates((current) => {
        if (current[id]?.dirty === dirty && current[id]?.busy === busy) {
          return current
        }
        return { ...current, [id]: { dirty, busy } }
      })
    },
    [],
  )

  const reportGenerationState = useCallback(
    (id: string, busy: boolean) => {
      setGenerationStates((current) =>
        current[id] === busy ? current : { ...current, [id]: busy },
      )
    },
    [],
  )
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  const [requestedTab, setActiveTab] = useState<'DRAFT' | 'APPROVED'>('DRAFT')

  const {
    data,
    loading,
    error: draftsError,
    refetch,
  } = useQuery<{ aiPlanningDrafts: AiPlanningDraft[] }>(
    LIST_DRAFTS,
    {
      variables: {
        input: {
          organizationId,
          projectId: project.id,
          first: 20,
        },
      },
      fetchPolicy: 'no-cache',
      notifyOnNetworkStatusChange: false,
    },
  )

  const [createDraft, createState] = useMutation<{
    createAiPlanningDraft: AiPlanningDraft
  }>(CREATE_DRAFT)

  const {
    data: usageData,
    error: usageError,
    refetch: refetchUsage,
  } = useQuery<{ aiPlanningUsage: AiPlanningUsage[] }>(GET_USAGE, {
    variables: {
      input: {
        organizationId,
        projectId: project.id,
      },
    },
    fetchPolicy: 'no-cache',
    pollInterval: 60000,
    notifyOnNetworkStatusChange: false,
  })

  const drafts = data?.aiPlanningDrafts ?? []
  const switchingLocked = createState.loading || drafts.some(
    (draft) => editorStates[draft.id]?.busy || generationStates[draft.id],
  )

  const hasDirtyDrafts = drafts.some(
    (draft) => editorStates[draft.id]?.dirty,
  )

  const hasUnsavedChanges =
    requirements.trim().length > 0 || hasDirtyDrafts

  const navigationProtected = hasUnsavedChanges || switchingLocked

  useEffect(() => {
    if (!navigationProtected) return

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

      if (switchingLocked) {
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }

      if (!window.confirm(
        'You have unsaved planning changes. Leave without saving?',
      )) {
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
  }, [navigationProtected, switchingLocked])

  const activeTab =
    requestedTab === 'DRAFT' &&
    selectedDraftId &&
    drafts.some(
      (draft) =>
        draft.id === selectedDraftId &&
        draft.status === 'APPROVED',
    )
      ? 'APPROVED'
      : requestedTab

  const activeDrafts = drafts.filter((draft) => draft.status === 'DRAFT')
  const approvedDrafts = drafts.filter((draft) => draft.status === 'APPROVED')
  const visibleDrafts = activeTab === 'DRAFT' ? activeDrafts : approvedDrafts

  const selectedDraft =
    visibleDrafts.find((draft) => draft.id === selectedDraftId) ??
    visibleDrafts[0]

  const {
    data: jobsData,
    loading: jobsLoading,
    error: jobsError,
    refetch: refetchJobs,
    startPolling,
    stopPolling,
  } = useQuery<{ aiPlanningJobs: AiPlanningJob[] }>(
    LIST_JOBS,
    {
      variables: {
        input: {
          organizationId,
          projectId: project.id,
          first: 100,
        },
      },
      fetchPolicy: 'no-cache',
      notifyOnNetworkStatusChange: false,
    },
  )

  const projectJobs = jobsData?.aiPlanningJobs ?? []

  const projectBusy = projectJobs.some(
    (job) => isActiveJob(job.status),
  )

  const wasProjectBusy = useRef(false)

  useEffect(() => {
    if (jobsLoading || jobsError || !jobsData) return

    if (wasProjectBusy.current && !projectBusy) {
      void refetchUsage().catch(() => undefined)
    }

    wasProjectBusy.current = projectBusy
  }, [
    projectBusy,
    jobsLoading,
    jobsError,
    jobsData,
    refetchUsage,
  ])

  useEffect(() => {
    if (projectBusy && !jobsError) {
      startPolling(2000)
    } else {
      stopPolling()
    }

    return () => stopPolling()
  }, [projectBusy, jobsError, startPolling, stopPolling])

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (
      submitting.current ||
      switchingLocked ||
      hasDirtyDrafts ||
      loading ||
      draftsError
    ) return

    const value = requirements.trim()

    if (
      !value ||
      [...value].length > PLANNER_LIMITS.requirementsCharacters ||
      [...value].some((character) => {
        const code = character.charCodeAt(0)
        return (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
          (code >= 127 && code <= 159)
      })
    ) {
      setError('Enter valid project requirements.')
      return
    }

    submitting.current = true
    setError('')
    setMessage('')

    try {
      const result = await createDraft({
        variables: {
          input: {
            organizationId,
            projectId: project.id,
            requirements: value,
          },
        },
      })

      if (!result.data?.createAiPlanningDraft) {
        throw new Error('Missing draft')
      }

      setActiveTab('DRAFT')
      setSelectedDraftId(result.data.createAiPlanningDraft.id)
      setRequirements('')
      setMessage('Draft created successfully.')

      try {
        await refetch()
      } catch {
        setMessage('Draft created. Reload to refresh your drafts.')
      }
    } catch {
      setError('Could not confirm draft creation. Refresh your drafts before retrying.')
    } finally {
      submitting.current = false
    }
  }

  return (
    <main className="tf-planner-page min-h-screen text-[var(--app-text)]">
      <div className="tf-planner-content mx-auto space-y-5">

        <header className="tf-planner-header">
          <Link
            to="/projects"
            className="cursor-pointer text-sm text-[var(--app-accent)] hover:underline"
          >
            ← Back to projects
          </Link>

          <p className="mt-7 text-xs font-semibold uppercase tracking-widest text-[var(--app-accent)]">
            AI workspace
          </p>

          <h1 className="tf-planner-title mt-2 text-3xl font-semibold tracking-tight">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" />
              </svg>
            Plan with AI
          </h1>

          <p className="tf-planner-project mt-3">
            {project.name}
          </p>

          <p className="mt-2 text-sm text-[var(--app-muted)]">
            Describe your project, review its draft plan,
            and approve tasks when you are ready.
          </p>
        </header>

        <section className={`${cardClass} tf-planner-card`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Create a project plan</h2>
              <p className="mt-1 text-xs text-[var(--app-muted)]">
                Turn your project requirements into an actionable plan.
              </p>
            </div>
            <button
              type="button"
              aria-expanded={showRequirements || drafts.length === 0}
              aria-controls="planner-create-form"
              disabled={switchingLocked || drafts.length === 0}
              onClick={() => setShowRequirements((current) => !current)}
              className={`${buttonClass} bg-[var(--app-accent-surface)]`}
            >
              {showRequirements || drafts.length === 0
                ? 'Hide form'
                : '+ New plan'}
            </button>
          </div>

          <form
            id="planner-create-form"
            hidden={!showRequirements && drafts.length > 0}
            onSubmit={handleCreate}
            className="mt-5 space-y-4"
          >

            <label
              htmlFor="planner-requirements"
              className="block text-sm font-medium"
            >
              What do you want to build?
            </label>

            <textarea
              id="planner-requirements"
              required
              rows={3}
              maxLength={PLANNER_LIMITS.requirementsCharacters}
              value={requirements}
              onChange={(event) => setRequirements(event.target.value)}
              placeholder="Describe your goals, features and deliverables..."
              className="w-full resize-y rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4 text-sm outline-none focus:ring-2 focus:ring-[var(--app-focus)]"
            />

            <p className="text-right text-xs text-[var(--app-muted)]">
              {[...requirements].length}/3000
            </p>

            <p className="tf-planner-privacy text-xs text-[var(--app-muted)]">
              Do not include passwords, API keys or confidential information.
              Creating a draft does not create actual project tasks.
            </p>

            <button
              type="submit"
              disabled={
                !requirements.trim() ||
                hasDirtyDrafts ||
                switchingLocked ||
                loading ||
                Boolean(draftsError)
              }
              className={buttonClass}
            >
              {createState.loading ? 'Creating…' : 'Create planning draft'}
            </button>

            {hasDirtyDrafts && (
              <p className="text-xs text-[var(--planner-priority-high)]">
                Save or discard existing plan changes before creating a new draft.
              </p>
            )}

            {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
            {message && <p role="status" className="text-sm text-[var(--app-accent)]">{message}</p>}
          </form>
        </section>

        <section className={`${cardClass} tf-planner-card`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Planning drafts</h2>
            <span className="text-xs text-[var(--app-muted)]">
              {drafts.length} loaded plans
            </span>
          </div>

          <div className="tf-planner-tabs mt-4 flex flex-wrap gap-2">
            {([
              ['DRAFT', 'Active Drafts', activeDrafts.length],
              ['APPROVED', 'Approved Plans', approvedDrafts.length],
            ] as const).map(([status, label, count]) => (
              <button
                key={status}
                type="button"
                aria-pressed={activeTab === status}
                disabled={switchingLocked}
                onClick={() => {
                  if (switchingLocked) return
                  setActiveTab(status)
                  const candidates =
                    status === 'DRAFT' ? activeDrafts : approvedDrafts
                  setSelectedDraftId(candidates[0]?.id ?? null)
                }}
                className={`${buttonClass} ${
                  activeTab === status
                    ? 'bg-[var(--app-accent-surface)]'
                    : 'border-transparent'
                }`}
              >
                {label} ({count})
              </button>
            ))}
          </div>

          {loading ? (
            <p role="status" className="mt-4">Loading drafts…</p>
          ) : draftsError ? (
            <div role="alert" className="tf-planner-error mt-4 space-y-3">
              <p>Could not load planning drafts.</p>
              <button
                type="button"
                className={buttonClass}
                onClick={() => void refetch().catch(() => undefined)}
              >
                Retry
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <p className="tf-planner-empty mt-5 text-sm text-[var(--app-muted)]">
              No drafts yet. Create your first planning draft above.
            </p>
          ) : (
            <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-[260px_minmax(0,1fr)]">
              <aside aria-label="Select planning draft" className="min-w-0 space-y-2">
                {visibleDrafts.length === 0 && (
                  <p className="rounded-xl border border-dashed border-[var(--app-border)] p-4 text-sm text-[var(--app-muted)]">
                    {activeTab === 'DRAFT'
                      ? 'No active drafts.'
                      : 'No approved plans.'}
                  </p>
                )}
                {visibleDrafts.map((draft) => (
                  <button
                    key={draft.id}
                    type="button"
                    aria-pressed={selectedDraft?.id === draft.id}
                    disabled={switchingLocked}
                    onClick={() => {
                      if (!switchingLocked) {
                        setActiveTab(draft.status)
                        setSelectedDraftId(draft.id)
                      }
                    }}
                    className={`w-full cursor-pointer rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                      selectedDraft?.id === draft.id
                        ? 'border-[var(--app-accent)] bg-[var(--app-accent-surface)]'
                        : 'border-[var(--app-border)] hover:bg-[var(--app-surface-hover)]'
                    }`}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span data-plan-status={draft.status}>
                        {draft.status}
                      </span>
                      <span className="text-[var(--app-muted)]">
                        V{draft.currentVersion}
                      </span>
                    </span>
                    {editorStates[draft.id]?.dirty && (
                      <span className="mt-2 block text-xs font-semibold text-[var(--planner-priority-high)]">
                        Unsaved changes
                      </span>
                    )}
                    <span className="mt-2 block max-h-[3.9em] overflow-hidden break-words text-sm font-medium leading-[1.3]">
                      {draft.requirements}
                    </span>
                    <span className="mt-2 block text-xs text-[var(--app-muted)]">
                      {new Date(draft.updatedAt).toLocaleDateString()}
                    </span>
                  </button>
                ))}
              </aside>

              <div className="min-w-0">
              {drafts.map((draft) => (
                <article
                  key={draft.id}
                  hidden={selectedDraft?.id !== draft.id}
                  className="min-w-0 rounded-xl border border-[var(--app-border)] p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span data-plan-status={draft.status}>
                      {draft.status}
                    </span>
                    <span className="text-xs text-[var(--app-muted)]">
                      Version {draft.currentVersion}
                    </span>
                  </div>

                  <details className="mt-3 rounded-lg bg-[var(--app-bg)] p-3">
                    <summary className="cursor-pointer text-sm font-semibold">
                      Project requirements
                    </summary>
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
                      {draft.requirements}
                    </p>
                  </details>

                  <PlannerGeneration
                    draft={draft}
                    onDraftChanged={refetch}
                    projectJobs={projectJobs}
                    loading={jobsLoading}
                    jobsError={Boolean(jobsError) || !jobsData}
                    refetch={refetchJobs}
                    onBusyChange={reportGenerationState}
                    usage={usageData?.aiPlanningUsage}
                    usageUnavailable={Boolean(usageError) || !usageData}
                    onUsageRefresh={refetchUsage}
                    editorBlocked={Boolean(
                      editorStates[draft.id]?.dirty ||
                      editorStates[draft.id]?.busy
                    )}
                  />

                  {draft.currentVersion > 1 && (
                    <PlannerEditor
                      draft={draft}
                      onDraftChanged={refetch}
                      onEditorStateChange={reportEditorState}
                      generationLocked={Boolean(
                        generationStates[draft.id] ||
                        jobsLoading ||
                        jobsError ||
                        !jobsData ||
                        projectJobs.some(
                          (job) =>
                            job.draftId === draft.id &&
                            isActiveJob(job.status)
                        )
                      )}
                      onApprovalStarted={() => {
                        setSelectedDraftId(draft.id)
                        setActiveTab('DRAFT')
                      }}
                    />
                  )}
                </article>
              ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  )
}

function PlannerAccess({
  organizationId,
  projectId,
}: {
  organizationId: string
  projectId: string
}) {
  const { user } = useAuth()

  const members = useQuery<{
    organizationMembers: Member[]
  }>(ORGANIZATION_MEMBERS, {
    variables: { organizationId },
    fetchPolicy: 'no-cache',
  })

  const role = members.data?.organizationMembers.find(
    (member) => member.user.id === user?.id,
  )?.role

  const privileged =
    !members.loading &&
    !members.error &&
    (role === 'ADMIN' || role === 'MANAGER')

  const projects = useQuery<{
    projects: Project[]
  }>(ORGANIZATION_PROJECTS, {
    variables: {
      organizationId,
      includeArchived: false,
    },
    skip: !privileged,
    fetchPolicy: 'no-cache',
  })

  const project = projects.data?.projects.find(
    (item) =>
      item.id === projectId &&
      item.organizationId === organizationId &&
      item.status === 'ACTIVE',
  )

  const team = useQuery<{
    projectMembers: { userId: string }[]
  }>(TASK_PROJECT_MEMBERS, {
    variables: { organizationId, projectId },
    skip: !privileged || role !== 'MANAGER' || !project,
    fetchPolicy: 'no-cache',
  })

  const authorized =
    privileged &&
    Boolean(project) &&
    !projects.error &&
    (
      role === 'ADMIN' ||
      (
        !team.loading &&
        !team.error &&
        team.data?.projectMembers.some(
          (member) => member.userId === user?.id,
        )
      )
    )

  if (members.loading || (privileged && projects.loading) ||
      (role === 'MANAGER' && project && team.loading)) {
    return <p role="status" className="p-8">Checking planner access…</p>
  }

  if (!authorized || !project) {
    return (
      <section className="space-y-4 p-8">
        <h1 className="text-xl font-semibold">Planner unavailable</h1>
        <p role="alert">
          You do not have access to this active project's planner.
        </p>
        <Link to="/projects" className={buttonClass}>
          Back to projects
        </Link>
      </section>
    )
  }

  return (
    <PlannerWorkspace
      organizationId={organizationId}
      project={project}
    />
  )
}

export default function AiPlanner() {
  const { organizationId, projectId } = useParams()

  if (!AI_PLANNER_ENABLED || !organizationId || !projectId) {
    return (
      <section className="space-y-4 p-8">
        <h1>AI Planner is unavailable.</h1>
        <Link to="/projects" className={buttonClass}>
          Back to projects
        </Link>
      </section>
    )
  }

  return (
    <PlannerAccess
      key={`${organizationId}:${projectId}`}
      organizationId={organizationId}
      projectId={projectId}
    />
  )
}
