import { useEffect, useRef, useState } from 'react'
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
} from '../features/ai-planner/ai-planner.graphql'
import type {
  AiPlanningDraft,
  AiPlanningJob,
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
  'rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-6'

function PlannerWorkspace({
  organizationId,
  project,
}: {
  organizationId: string
  project: Project
}) {
  const [requirements, setRequirements] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const submitting = useRef(false)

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

  const drafts = data?.aiPlanningDrafts ?? []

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

    if (submitting.current || loading || draftsError) return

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
    <main className="min-h-screen bg-[var(--app-bg)] text-[var(--app-text)]">
      <div className="mx-auto max-w-5xl space-y-8 px-5 py-10 sm:px-8">

        <header>
          <Link
            to="/projects"
            className="cursor-pointer text-sm text-[var(--app-accent)] hover:underline"
          >
            ← Back to projects
          </Link>

          <p className="mt-7 text-xs font-semibold uppercase tracking-widest text-[var(--app-accent)]">
            AI workspace
          </p>

          <h1 className="mt-3 text-4xl font-semibold tracking-tight">
            Plan with AI
          </h1>

          <p className="mt-3 text-sm text-[var(--app-muted)]">
            {project.name}
          </p>

          <p className="mt-2 text-sm text-[var(--app-muted)]">
            Describe your project, review its draft plan,
            and approve tasks when you are ready.
          </p>
        </header>

        <section className={cardClass}>
          <h2 className="text-xl font-medium">
            Project requirements
          </h2>

          <form onSubmit={handleCreate} className="mt-5 space-y-4">

            <label
              htmlFor="planner-requirements"
              className="block text-sm font-medium"
            >
              What do you want to build?
            </label>

            <textarea
              id="planner-requirements"
              required
              rows={6}
              maxLength={PLANNER_LIMITS.requirementsCharacters}
              value={requirements}
              onChange={(event) => setRequirements(event.target.value)}
              placeholder="Describe your goals, features and deliverables..."
              className="w-full resize-y rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4 text-sm outline-none focus:ring-2 focus:ring-[var(--app-focus)]"
            />

            <p className="text-right text-xs text-[var(--app-muted)]">
              {[...requirements].length}/3000
            </p>

            <p className="text-xs text-[var(--app-muted)]">
              Do not include passwords, API keys or confidential information.
              Creating a draft does not create actual project tasks.
            </p>

            <button
              type="submit"
              disabled={
                !requirements.trim() ||
                createState.loading ||
                loading ||
                Boolean(draftsError)
              }
              className={buttonClass}
            >
              {createState.loading ? 'Creating…' : 'Create planning draft'}
            </button>

            {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
            {message && <p role="status" className="text-sm text-[var(--app-accent)]">{message}</p>}
          </form>
        </section>

        <section className={cardClass}>
          <h2 className="text-xl font-medium">Planning drafts</h2>

          {loading ? (
            <p role="status" className="mt-4">Loading drafts…</p>
          ) : draftsError ? (
            <div role="alert" className="mt-4 space-y-3">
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
            <p className="mt-5 text-sm text-[var(--app-muted)]">
              No drafts yet. Create your first planning draft above.
            </p>
          ) : (
            <div className="mt-5 space-y-3">
              {drafts.map((draft) => (
                <article
                  key={draft.id}
                  className="rounded-xl border border-[var(--app-border)] p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--app-accent)]">
                      {draft.status}
                    </span>
                    <span className="text-xs text-[var(--app-muted)]">
                      Version {draft.currentVersion}
                    </span>
                  </div>

                  <p className="mt-3 whitespace-pre-wrap break-words text-sm">
                    {draft.requirements}
                  </p>

                  <PlannerGeneration
                    draft={draft}
                    onDraftChanged={refetch}
                    projectJobs={projectJobs}
                    loading={jobsLoading}
                    jobsError={Boolean(jobsError) || !jobsData}
                    refetch={refetchJobs}
                  />

                  {draft.currentVersion > 1 && (
                    <PlannerEditor
                      draft={draft}
                      onDraftChanged={refetch}
                    />
                  )}
                </article>
              ))}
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
