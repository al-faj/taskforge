import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@apollo/client/react'
import {
  REQUEST_JOB,
  CANCEL_JOB,
} from './ai-planner.graphql'
import {
  isActiveJob,
} from './types'
import type {
  AiPlanningDraft,
  AiPlanningJob,
} from './types'

const buttonClass =
  'cursor-pointer rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-sm font-medium transition hover:bg-[var(--app-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40'

type Props = {
  onBusyChange?: (id: string, busy: boolean) => void
  draft: AiPlanningDraft
  onDraftChanged: () => Promise<unknown>
  projectJobs: AiPlanningJob[]
  loading: boolean
  jobsError: boolean
  refetch: () => Promise<unknown>
}

type JobRequest = {
  version: number
  key: string
}

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Preparing generation',
  QUEUED: 'Waiting in queue',
  RUNNING: 'Generating your plan',
  SUCCEEDED: 'Plan generated',
  FAILED: 'Generation failed',
  CANCELLED: 'Generation cancelled',
  STALE: 'Draft changed during generation',
}

export default function PlannerGeneration({
  draft,
  onDraftChanged,
  projectJobs,
  loading,
  jobsError,
  refetch,
  onBusyChange,
}: Props) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    onBusyChange?.(draft.id, busy)
  }, [draft.id, busy, onBusyChange])

  useEffect(() => {
    return () => onBusyChange?.(draft.id, false)
  }, [draft.id, onBusyChange])
  const locked = useRef(false)
  const request = useRef<JobRequest | null>(null)
  const refreshedJob = useRef<string | null>(null)

  const draftJobs = projectJobs.filter(
    (job) =>
      job.draftId === draft.id &&
      job.organizationId === draft.organizationId &&
      job.projectId === draft.projectId,
  )

  const latestJob = [...draftJobs].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt),
  )[0]

  const activeJob = draftJobs.find(
    (job) => isActiveJob(job.status),
  )

  const projectBusy = projectJobs.some(
    (job) => isActiveJob(job.status),
  )

  const [requestJob] = useMutation<{
    requestAiPlanningJob: AiPlanningJob
  }>(REQUEST_JOB)

  const [cancelJob] = useMutation<{
    cancelAiPlanningJob: AiPlanningJob
  }>(CANCEL_JOB)

  useEffect(() => {
    if (
      latestJob?.status === 'SUCCEEDED' &&
      latestJob.resultVersion &&
      latestJob.resultVersion > draft.currentVersion &&
      refreshedJob.current !== latestJob.id
    ) {
      refreshedJob.current = latestJob.id

      void onDraftChanged().catch(() => {
        refreshedJob.current = null
      })
    }
  }, [
    latestJob?.id,
    latestJob?.status,
    latestJob?.resultVersion,
    draft.currentVersion,
    onDraftChanged,
  ])

  async function generate() {
    if (
      locked.current ||
      projectBusy ||
      loading ||
      jobsError ||
      draft.status !== 'DRAFT' ||
      draft.currentVersion !== 1
    ) return

    locked.current = true
    setBusy(true)
    setError('')

    try {
      if (request.current?.version !== draft.currentVersion) {
        request.current = {
          version: draft.currentVersion,
          key: crypto.randomUUID(),
        }
      }

      const response = await requestJob({
        variables: {
          input: {
            organizationId: draft.organizationId,
            draftId: draft.id,
            expectedVersion: draft.currentVersion,
            action: 'GENERATE',
            idempotencyKey: request.current.key,
          },
        },
      })

      if (!response.data?.requestAiPlanningJob) {
        throw new Error('Missing job result')
      }

      await refetch()
      request.current = null
    } catch {
      setError(
        'Could not confirm generation. Refresh job status before trying again. Your existing draft has been preserved.',
      )

      try {
        await refetch()
      } catch {
        // Keep the original idempotency key for retry.
      }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function cancel() {
    if (!activeJob || locked.current || activeJob.cancelRequestedAt) return

    locked.current = true
    setBusy(true)
    setError('')

    try {
      await cancelJob({
        variables: {
          organizationId: draft.organizationId,
          jobId: activeJob.id,
        },
      })

      await refetch()
    } catch {
      setError('Could not confirm cancellation. Refresh job status.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  if (draft.status === 'APPROVED') {
    return (
      <p className="mt-4 text-xs text-[var(--app-muted)]">
        This draft has already been approved.
      </p>
    )
  }

  return (
    <section
      aria-label="AI generation"
      className="mt-5 space-y-4 border-t border-[var(--app-border)] pt-4"
    >
      {loading ? (
        <p role="status" className="text-sm">
          Checking generation status…
        </p>
      ) : jobsError ? (
        <div role="alert" className="space-y-3">
          <p className="text-sm text-rose-500">
            Could not verify generation status.
          </p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void refetch().catch(() => undefined)}
          >
            Refresh status
          </button>
        </div>
      ) : (
        <>
          {latestJob && (
            <div role="status" aria-live="polite" className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                {activeJob && (
                  <span
                    aria-hidden="true"
                    className="size-4 animate-spin rounded-full border-2 border-[var(--app-border)] border-t-[var(--app-accent)]"
                  />
                )}
                <span className="text-sm font-medium">
                  {STATUS_LABELS[latestJob.status] ?? 'Generation status unavailable'}
                </span>
              </div>

              {latestJob.cancelRequestedAt &&
                isActiveJob(latestJob.status) && (
                  <p className="text-xs text-[var(--app-muted)]">
                    Cancellation requested.
                  </p>
                )}

              {latestJob.status === 'FAILED' && (
                <p className="text-xs text-rose-500">
                  Generation could not be completed.
                  Your saved draft has not been replaced.
                </p>
              )}

              {latestJob.status === 'SUCCEEDED' &&
                latestJob.resultVersion && (
                  <p className="text-xs text-[var(--app-muted)]">
                    Generated version {latestJob.resultVersion}.
                    Review the plan before approving.
                  </p>
                )}
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy || projectBusy || draft.currentVersion > 1}
              onClick={() => void generate()}
              className={`${buttonClass} text-[var(--app-accent)]`}
            >
              {busy ? 'Processing…' : 'Generate AI plan'}
            </button>

            {activeJob && (
              <button
                type="button"
                disabled={busy || Boolean(activeJob.cancelRequestedAt)}
                onClick={() => void cancel()}
                className={`${buttonClass} text-rose-500`}
              >
                Cancel generation
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() => {
                void Promise.all([refetch(), onDraftChanged()])
                  .catch(() => setError('Could not refresh the planner.'))
              }}
            >
              Refresh status
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-rose-500">
          {error}
        </p>
      )}
    </section>
  )
}
