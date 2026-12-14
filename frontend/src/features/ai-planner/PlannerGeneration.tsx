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
  AiPlanningUsage,
} from './types'
import { summarizeUsage } from './planner-usage'
import { classifyPlanningError } from './planner-request-error'

const buttonClass =
  'cursor-pointer rounded-xl border border-[var(--app-border)] px-4 py-2.5 text-sm font-medium transition hover:bg-[var(--app-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40'

type PlanningAction = 'GENERATE' | 'ADD' | 'IMPROVE' | 'REGENERATE'

type Props = {
  usage?: AiPlanningUsage[]
  usageUnavailable?: boolean
  onUsageRefresh?: () => Promise<unknown>
  editorBlocked?: boolean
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
  action: PlanningAction
  instruction: string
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
  editorBlocked = false,
  usage,
  usageUnavailable = false,
  onUsageRefresh,
}: Props) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [action, setAction] = useState<PlanningAction>('ADD')
  const [confirmedVersion, setConfirmedVersion] =
    useState<number | null>(null)

  const confirmed = confirmedVersion === draft.currentVersion

  function setConfirmed(value: boolean) {
    setConfirmedVersion(value ? draft.currentVersion : null)
  }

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

  let taskCount = -1

  try {
    const saved = JSON.parse(draft.document)
    if (
      saved.schemaVersion === 1 &&
      Array.isArray(saved.tasks) &&
      Array.isArray(saved.dependencies)
    ) {
      taskCount = saved.tasks.length
    }
  } catch {
    // Invalid saved documents must not be sent to the provider.
  }

  const initialPlan = taskCount === 0
  const refinementInstruction = instruction.trim()

  const validInstruction =
    refinementInstruction.length > 0 &&
    [...refinementInstruction].length <= 2000 &&
    ![...instruction].some((character) => {
      const code = character.charCodeAt(0)

      return (
        code <= 8 ||
        code === 11 ||
        code === 12 ||
        (code >= 14 && code <= 31) ||
        (code >= 127 && code <= 159)
      )
    })

  const awaitingVersion = Boolean(
    latestJob?.status === 'SUCCEEDED' &&
    latestJob.resultVersion &&
    latestJob.resultVersion > draft.currentVersion
  )

  const quotaStatus = summarizeUsage(usage)
  const quotaBlocked =
    usageUnavailable || Boolean(quotaStatus?.exhausted)

  const generationBlocked =
    busy ||
    quotaBlocked ||
    editorBlocked ||
    projectBusy ||
    loading ||
    jobsError ||
    awaitingVersion ||
    taskCount < 0 ||
    draft.status !== 'DRAFT'

  async function generate(
    requestedAction: PlanningAction = 'GENERATE',
  ) {
    if (
      locked.current ||
      generationBlocked ||
      !confirmed ||
      (requestedAction === 'GENERATE' && !initialPlan) ||
      (requestedAction !== 'GENERATE' && (
        initialPlan ||
        !validInstruction ||
        !confirmed
      )) ||
      (requestedAction === 'ADD' && taskCount >= 10)
    ) return

    locked.current = true
    setBusy(true)
    setError('')

    try {
      const submittedInstruction =
        requestedAction === 'GENERATE' ? '' : refinementInstruction

      if (
        request.current &&
        request.current.version === draft.currentVersion &&
        (
          request.current.action !== requestedAction ||
          request.current.instruction !== submittedInstruction
        )
      ) {
        throw new Error('Previous request outcome must be confirmed first')
      }

      if (request.current?.version !== draft.currentVersion) {
        request.current = {
          version: draft.currentVersion,
          action: requestedAction,
          instruction: submittedInstruction,
          key: crypto.randomUUID(),
        }
      }

      const response = await requestJob({
        variables: {
          input: {
            organizationId: draft.organizationId,
            draftId: draft.id,
            expectedVersion: draft.currentVersion,
            action: requestedAction,
            privacyAcknowledged: true,
            ...(submittedInstruction
              ? { instruction: submittedInstruction }
              : {}),
            idempotencyKey: request.current.key,
          },
        },
      })

      if (!response.data?.requestAiPlanningJob) {
        throw new Error('Missing job result')
      }

      const submitted = response.data.requestAiPlanningJob

      if (
        submitted.organizationId !== draft.organizationId ||
        submitted.projectId !== draft.projectId ||
        submitted.draftId !== draft.id ||
        submitted.action !== requestedAction ||
        submitted.baseVersion !== draft.currentVersion
      ) {
        throw new Error('Unexpected planning job result')
      }

      await refetch()
      request.current = null
      await onUsageRefresh?.().catch(() => undefined)
      setInstruction('')
      setConfirmed(false)
    } catch (cause) {
      const failure = classifyPlanningError(cause)

      if (failure.definitiveRejection) {
        request.current = null
      }

      setError(failure.message)

      try {
        await refetch()
        await onUsageRefresh?.()
      } catch {
        // Keep the original idempotency key for retry.
      }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  const refinementBlocked =
    generationBlocked ||
    !validInstruction ||
    !confirmed ||
    (action === 'ADD' && taskCount >= 10)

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
      {quotaStatus && !usageUnavailable && (
        <section
          aria-label="Daily AI usage"
          className="space-y-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Daily AI usage</h3>
            <span className="text-xs font-medium text-[var(--app-muted)]">
              {quotaStatus.remaining} requests remaining
            </span>
          </div>

          {quotaStatus.rows.map((row) => (
            <div key={row.scope} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span>
                  {row.scope === 'USER' ? 'Your usage' : 'Organization usage'}
                </span>
                <span>{row.usedRequests}/{row.limit} used</span>
              </div>

              <progress
                aria-label={`${row.scope} daily usage`}
                max={Math.max(1, row.limit)}
                value={Math.min(row.limit, row.usedRequests + row.reservedRequests)}
                className="h-2 w-full overflow-hidden rounded-full accent-[var(--app-accent)]"
              />

              {row.reservedRequests > 0 && (
                <p className="text-xs text-[var(--app-muted)]">
                  {row.reservedRequests} reserved
                </p>
              )}
            </div>
          ))}

          <p className="text-xs text-[var(--app-muted)]">
            Usage refreshes automatically. Limits reset daily
            according to the provider's quota window.
          </p>

          {quotaStatus.exhausted && (
            <p role="status" className="text-sm font-medium text-amber-500">
              {quotaStatus.message}
            </p>
          )}
        </section>
      )}

      {usageUnavailable && (
        <p role="status" className="text-xs text-amber-500">
          AI usage is unavailable. Refresh usage before submitting another request.
        </p>
      )}

      {onUsageRefresh && (
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          onClick={() => void onUsageRefresh().catch(() => {
            setError('Could not refresh AI usage.')
          })}
        >
          Refresh usage
        </button>
      )}

      {initialPlan && (
        <label className="flex items-start gap-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4 text-xs text-[var(--app-muted)]">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={generationBlocked}
            className="mt-0.5 cursor-pointer disabled:cursor-not-allowed"
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>
            I confirm that the project requirements contain no
            confidential information, personal data or credentials.
            When an external AI provider is configured, these
            requirements may be sent to that provider.
          </span>
        </label>
      )}

      {draft.status === 'DRAFT' && taskCount > 0 && (
        <section
          aria-label="AI plan refinement"
          className="mb-4 space-y-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4"
        >
          <div>
            <h3 className="text-sm font-semibold">Refine your plan with AI</h3>
            <p className="mt-1 text-xs text-[var(--app-muted)]">
              Work from saved version V{draft.currentVersion}.
              Existing versions are preserved.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {([
              ['ADD', 'Add tasks'],
              ['IMPROVE', 'Improve plan'],
              ['REGENERATE', 'Regenerate plan'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={action === value}
                disabled={generationBlocked}
                className={`${buttonClass} ${
                  action === value
                    ? 'border-[var(--app-accent)] text-[var(--app-accent)]'
                    : ''
                }`}
                onClick={() => {
                  setAction(value)
                  setConfirmed(false)
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <p className="text-xs text-[var(--app-muted)]">
            {action === 'ADD'
              ? 'Add new root tasks without modifying existing tasks.'
              : action === 'IMPROVE'
                ? 'Refine existing tasks, subtasks and checklists.'
                : 'Generate a fresh plan from your project requirements.'}
          </p>

          <label className="block text-xs font-medium">
            Custom instructions
            <textarea
              value={instruction}
              disabled={generationBlocked}
              maxLength={2000}
              rows={4}
              onChange={(event) => {
                setInstruction(event.target.value)
                setConfirmed(false)
              }}
              placeholder="Describe what should change in your plan..."
              className="mt-2 w-full resize-y rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] p-3 text-sm"
            />
          </label>

          <p className="text-right text-xs text-[var(--app-muted)]">
            {instruction.length}/2000
          </p>

          <label className="flex items-start gap-2 text-xs text-[var(--app-muted)]">
            <input
              type="checkbox"
              className="mt-0.5 cursor-pointer disabled:cursor-not-allowed"
              checked={confirmed}
              disabled={generationBlocked}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              I confirm that the project requirements, saved plan and
              instructions contain no confidential information,
              personal data or credentials.
              When an external AI provider is configured, this context
              may be sent to that provider.
            </span>
          </label>

          {editorBlocked && (
            <p className="text-xs text-amber-500">
              Save or discard your changes before refining the plan.
            </p>
          )}

          {action === 'ADD' && taskCount >= 10 && (
            <p className="text-xs text-amber-500">
              This plan has reached the maximum of 10 root tasks.
            </p>
          )}

          <button
            type="button"
            disabled={refinementBlocked}
            className={`${buttonClass} border-[var(--app-accent)] text-[var(--app-accent)]`}
            data-tf-planner-primary="true"
onClick={() => void generate(action)}
          >
            {busy ? 'Submitting…' : 'Submit AI refinement'}
          </button>
        </section>
      )}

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
              disabled={generationBlocked || !initialPlan || !confirmed}
              data-tf-planner-primary="true"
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
