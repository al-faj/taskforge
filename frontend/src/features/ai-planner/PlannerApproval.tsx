import { useRef, useState } from 'react'
import { useApolloClient, useMutation } from '@apollo/client/react'
import {
  APPROVE_DRAFT,
  GET_DRAFT,
  LIST_JOBS,
} from './ai-planner.graphql'
import { isActiveJob } from './types'
import type {
  AiPlanningDraft,
  AiPlanningJob,
  AiDraftApproval,
} from './types'

type Props = {
  draft: AiPlanningDraft
  disabled: boolean
  taskCount: number
  onApprovalLock: (locked: boolean) => void
  onDraftChanged: () => Promise<unknown>
}

const buttonClass =
  'cursor-pointer rounded-xl border border-[var(--app-border)] px-4 py-3 text-sm font-medium transition hover:bg-[var(--app-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40'

export default function PlannerApproval({
  draft,
  disabled,
  taskCount,
  onApprovalLock,
  onDraftChanged,
}: Props) {
  const client = useApolloClient()

  const [confirmedVersion, setConfirmedVersion] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [approval, setApproval] = useState<AiDraftApproval | null>(null)

  const locked = useRef(false)
  const attempt = useRef<{ version: number; key: string } | null>(null)

  const [approveDraft] = useMutation<{
    approveAiPlanningDraft: AiDraftApproval
  }>(APPROVE_DRAFT)

  const confirmed = confirmedVersion === draft.currentVersion

  async function approve() {
    if (
      locked.current ||
      disabled ||
      !confirmed ||
      taskCount < 1 ||
      draft.status !== 'DRAFT'
    ) return

    locked.current = true
    onApprovalLock(true)
    let approvalSucceeded = false
    setBusy(true)
    setError('')

    try {
      const latest = await client.query<{
        aiPlanningDraft: AiPlanningDraft
      }>({
        query: GET_DRAFT,
        variables: {
          organizationId: draft.organizationId,
          draftId: draft.id,
        },
        fetchPolicy: 'no-cache',
      })

      const current = latest.data?.aiPlanningDraft

      if (
        !current ||
        current.id !== draft.id ||
        current.organizationId !== draft.organizationId ||
        current.projectId !== draft.projectId ||
        current.currentVersion !== draft.currentVersion ||
        current.document !== draft.document ||
        current.status !== 'DRAFT'
      ) {
        setError('The saved draft has changed. Refresh and review it again.')
        setConfirmedVersion(null)
        await onDraftChanged()
        return
      }

      const jobs = await client.query<{
        aiPlanningJobs: AiPlanningJob[]
      }>({
        query: LIST_JOBS,
        variables: {
          input: {
            organizationId: draft.organizationId,
            projectId: draft.projectId,
            first: 100,
          },
        },
        fetchPolicy: 'no-cache',
      })

      if (!Array.isArray(jobs.data?.aiPlanningJobs)) {
        throw new Error('Job status unavailable')
      }

      if (
        jobs.data.aiPlanningJobs.some(
          (job) => job.draftId === draft.id && isActiveJob(job.status),
        )
      ) {
        setError('Wait for generation to finish or cancel it before approval.')
        return
      }

      if (attempt.current?.version !== draft.currentVersion) {
        attempt.current = {
          version: draft.currentVersion,
          key: crypto.randomUUID(),
        }
      }

      const result = await approveDraft({
        variables: {
          input: {
            organizationId: draft.organizationId,
            draftId: draft.id,
            expectedVersion: draft.currentVersion,
            idempotencyKey: attempt.current.key,
          },
        },
      })

      const approved = result.data?.approveAiPlanningDraft

      if (
        !approved ||
        approved.draftId !== draft.id ||
        !Array.isArray(approved.taskIds) ||
        approved.taskIds.length === 0
      ) {
        throw new Error('Approval response unavailable')
      }

      approvalSucceeded = true
      setApproval(approved)
      setConfirmedVersion(null)

      try {
        await onDraftChanged()
      } catch {
        setError('Approval succeeded. Refresh to synchronize the planner.')
      }
    } catch {
      setError('Could not confirm approval. Refresh and check the saved draft before retrying.')
      setConfirmedVersion(null)
    } finally {
      locked.current = false
      if (!approvalSucceeded) onApprovalLock(false)
      setBusy(false)
    }
  }

  if (approval || draft.status === 'APPROVED') {
    return (
      <section data-tf-plan-approved="true" className="mt-5 space-y-2 rounded-xl border border-[var(--app-accent)] p-4">
        <h4 className="font-semibold text-[var(--app-accent)]">
          Plan approved
        </h4>
        <p role="status" className="text-sm">
          This plan has been converted into project tasks.
        </p>
        {error && (
          <div role="alert" className="space-y-2 text-sm">
            <p>{error}</p>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                void onDraftChanged().catch(() =>
                  setError('Could not synchronize the approved plan.'),
                )
              }}
            >
              Refresh approved plan
            </button>
          </div>
        )}
        {approval && (
          <p className="text-xs text-[var(--app-muted)]">
            {approval.taskIds.length} task records returned.
          </p>
        )}
      </section>
    )
  }

  return (
    <section
      aria-label="Plan approval"
      className="mt-5 space-y-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-base font-semibold">
          Approve project plan
        </h4>
        <span className="rounded-md bg-[var(--app-accent-surface)] px-2 py-1 text-xs font-semibold text-[var(--app-accent)]">
          Human approval required
        </span>
      </div>

      <p className="text-sm text-[var(--app-muted)]">
        Approval creates actual tasks, subtasks, checklists and dependencies
        from the saved plan. Tasks are not automatically assigned.
      </p>

      <p className="text-xs text-[var(--app-muted)]">
        Saved version {draft.currentVersion} · {taskCount} root tasks
      </p>

      <label className="flex items-start gap-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] p-3 text-sm">
        <input
          type="checkbox"
          checked={confirmed && !disabled}
          disabled={disabled || busy || taskCount < 1}
          className="mt-1 cursor-pointer disabled:cursor-not-allowed"
          onChange={(event) =>
            setConfirmedVersion(
              event.target.checked ? draft.currentVersion : null,
            )
          }
        />
        <span>
          I have reviewed this saved plan and authorize the creation
          of actual project tasks.
        </span>
      </label>

      {disabled && (
        <p className="text-xs text-amber-500">
          Save or reload your changes before approving.
        </p>
      )}

      <button
        type="button"
        disabled={
          disabled ||
          busy ||
          !confirmed ||
          taskCount < 1
        }
        className={`${buttonClass} border-transparent bg-[var(--app-accent)] font-semibold text-[var(--app-bg)] hover:opacity-90`}
        data-tf-planner-primary="true"
onClick={() => void approve()}
      >
        {busy ? 'Approving…' : 'Approve and create tasks'}
      </button>

      {error && (
        <p role="alert" className="text-sm text-rose-500">
          {error}
        </p>
      )}
    </section>
  )
}
