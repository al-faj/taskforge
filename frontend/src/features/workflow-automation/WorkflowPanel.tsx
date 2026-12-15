import './WorkflowPremium.css'
import { useEffect, useRef, useState } from 'react'
import { useApolloClient, useQuery } from '@apollo/client/react'
import { getSessionVersion } from '../../lib/auth-tokens'

import {
  WORKFLOW_RULES,
  CREATE_WORKFLOW_RULE,
  TOGGLE_WORKFLOW_RULE,
  WORKFLOW_HISTORY,
  type WorkflowRule,
  type WorkflowHistoryPage,
} from './workflow.graphql'

interface Scope {
  organizationId: string
  projectId: string
}

const templates = [
  {
    trigger: 'HIGH_PRIORITY_TASK_CREATED',
    action: 'NOTIFY_PROJECT_MANAGERS',
    title: 'High-priority task created',
    description: 'Notify project managers when a high or urgent priority task is created.',
  },
  {
    trigger: 'TASK_ASSIGNED',
    action: 'NOTIFY_ASSIGNEE',
    title: 'Task assigned',
    description: 'Notify the employee when a task is assigned to them.',
  },
  {
    trigger: 'TASK_ENTERED_REVIEW',
    action: 'NOTIFY_PROJECT_MANAGERS',
    title: 'Task enters review',
    description: 'Notify project managers when a task moves to In Review.',
  },
  {
    trigger: 'TASK_OVERDUE',
    action: 'NOTIFY_PROJECT_MANAGERS',
    title: 'Task becomes overdue',
    description: 'Notify project managers when an unfinished task crosses its deadline.',
  },
  {
    trigger: 'DEPENDENCY_UNBLOCKED',
    action: 'NOTIFY_UNBLOCKED_ASSIGNEE',
    title: 'Dependencies completed',
    description: 'Notify the assigned employee when all task dependencies are completed.',
  },
] as const

const button =
  'cursor-pointer rounded-xl border border-white/10 px-4 py-2 text-sm transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40'

function readable(value: string) {
  return value.toLowerCase().replaceAll('_', ' ')
}

function triggerTitle(trigger: string) {
  return templates.find(item => item.trigger === trigger)?.title
    ?? readable(trigger)
}

function HistoryPage({
  scope,
  after,
  onNext,
  onFirst,
}: {
  scope: Scope
  after: string | null
  onNext: (cursor: string) => void
  onFirst: () => void
}) {
  const { data, loading, error, refetch } = useQuery<{
    workflowExecutions: WorkflowHistoryPage
  }>(WORKFLOW_HISTORY, {
    variables: { ...scope, after },
    fetchPolicy: 'no-cache',
    notifyOnNetworkStatusChange: true,
  })

  const page = !error && !loading
    ? data?.workflowExecutions
    : undefined

  return (
    <section className="tf-workflow-history space-y-4 rounded-2xl border border-white/10 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Execution history</h3>

        <button
          type="button"
          className={button}
          disabled={loading}
          onClick={() => { void refetch().catch(() => undefined) }}
        >
          Refresh history
        </button>
      </div>

      {loading && <p role="status">Loading history…</p>}

      {error && (
        <p role="alert" className="text-sm text-rose-400">
          Execution history is unavailable.
        </p>
      )}

      {page?.items.length === 0 && (
        <p className="text-sm opacity-60">
          No automation executions yet.
        </p>
      )}

      {page?.items.map(item => (
        <article
          key={item.id}
          data-tf-workflow-outcome={item.outcome}
          className="rounded-xl border border-white/10 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">
              {triggerTitle(item.trigger)}
            </h4>

            <span className={
              'rounded-lg px-2 py-1 text-xs capitalize ' +
              (item.outcome === 'SKIPPED'
                ? 'bg-amber-500/10 text-amber-400'
                : 'bg-teal-500/10 text-teal-400')
            }>
              {readable(item.outcome)}
            </span>
          </div>

          <p className="mt-2 text-xs opacity-60">
            {new Date(item.createdAt).toLocaleString()}
          </p>

          <p className="mt-1 break-all text-xs opacity-60">
            Task ID: {item.taskId}
          </p>

          {item.reason && (
            <p className="mt-2 text-xs capitalize opacity-70">
              {readable(item.reason)}
            </p>
          )}
        </article>
      ))}

      <div className="flex flex-wrap gap-2">
        {after && (
          <button
            type="button"
            className={button}
            onClick={onFirst}
          >
            Latest executions
          </button>
        )}

        {page?.hasMore && page.nextCursor && (
          <button
            type="button"
            className={button}
            onClick={() => onNext(page.nextCursor!)}
          >
            Older executions
          </button>
        )}
      </div>
    </section>
  )
}

export default function WorkflowPanel({
  organizationId,
  projectId,
}: Scope) {
  const client = useApolloClient()
  const scope = { organizationId, projectId }

  const mounted = useRef(false)
  const locked = useRef(false)

  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [after, setAfter] = useState<string | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const { data, loading, error, refetch } = useQuery<{
    workflowRules: WorkflowRule[]
  }>(WORKFLOW_RULES, {
    variables: scope,
    fetchPolicy: 'no-cache',
    pollInterval: 15000,
    notifyOnNetworkStatusChange: false,
  })

  const rules = !error && !loading
    ? data?.workflowRules
    : undefined

  async function run(
    action: () => Promise<unknown>,
  ) {
    if (locked.current || !rules) return

    locked.current = true

    const session = getSessionVersion()

    const valid = () =>
      mounted.current && session === getSessionVersion()

    setBusy(true)
    setActionError('')

    try {
      await action()

      if (valid()) await refetch()
    } catch {
      if (valid()) {
        setActionError(
          'Request could not be completed. Check project access or service availability.',
        )

        await refetch().catch(() => undefined)
      }
    } finally {
      locked.current = false

      if (valid()) setBusy(false)
    }
  }

  function createRule(
    template: typeof templates[number],
  ) {
    if (rules?.some(rule => rule.trigger === template.trigger)) {
      return
    }

    void run(async () => {
      const result = await client.mutate<{
        createWorkflowRule: WorkflowRule
      }>({
        mutation: CREATE_WORKFLOW_RULE,
        variables: {
          ...scope,
          trigger: template.trigger,
          action: template.action,
        },
        fetchPolicy: 'no-cache',
      })

      if (!result.data?.createWorkflowRule) {
        throw new Error('Missing workflow rule')
      }
    })
  }

  function toggleRule(rule: WorkflowRule) {
    void run(async () => {
      const result = await client.mutate<{
        setWorkflowRuleEnabled: WorkflowRule
      }>({
        mutation: TOGGLE_WORKFLOW_RULE,
        variables: {
          ...scope,
          ruleId: rule.id,
          enabled: !rule.enabled,
        },
        fetchPolicy: 'no-cache',
      })

      if (!result.data?.setWorkflowRuleEnabled) {
        throw new Error('Missing workflow rule')
      }
    })
  }

  return (
    <section className="tf-workflow space-y-6 text-[var(--app-text)]" data-tf-dismiss-busy={busy}>
      <header>
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-400">
          Project automation
        </p>

        <h2 className="mt-2 text-xl font-semibold">
          Workflow Automation
        </h2>

        <p className="mt-2 text-sm opacity-70">
          Configure automatic notifications for important project events.
          Rules are disabled until explicitly activated.
        </p>
      </header>

      {loading && !rules && (
        <p role="status">Checking project permissions…</p>
      )}

      {error && (
        <p role="alert" className="text-sm text-rose-400">
          Workflow automation is unavailable for this project.
        </p>
      )}

      {actionError && (
        <p role="alert" className="text-sm text-rose-400">
          {actionError}
        </p>
      )}

      {rules && (
        <>
          <div className="tf-workflow-stats grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-white/10 p-4">
              <p className="text-xs opacity-60">Active rules</p>
              <p className="mt-1 text-2xl font-semibold text-teal-400">
                {rules.filter(rule => rule.enabled).length}
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 p-4">
              <p className="text-xs opacity-60">Configured rules</p>
              <p className="mt-1 text-2xl font-semibold">
                {rules.length} / {templates.length}
              </p>
            </div>
          </div>

          <section className="tf-workflow-rules space-y-3">
            <h3 className="font-semibold">Automation rules</h3>

            {templates.map(template => {
              const rule = rules.find(
                item => item.trigger === template.trigger,
              )

              return (
                <article
                  key={template.trigger}
                  data-tf-workflow-state={rule ? (rule.enabled ? 'active' : 'disabled') : 'unconfigured'}
                  className="rounded-2xl border border-white/10 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-medium">{template.title}</h4>

                    <span className={
                      'rounded-lg px-2 py-1 text-xs ' +
                      (rule?.enabled
                        ? 'bg-teal-500/10 text-teal-400'
                        : 'bg-white/5 opacity-70')
                    }>
                      {rule
                        ? rule.enabled ? 'Active' : 'Disabled'
                        : 'Not configured'}
                    </span>
                  </div>

                  <p className="mt-2 text-sm opacity-70">
                    {template.description}
                  </p>

                  <div className="mt-4">
                    <button
                      type="button"
                      data-tf-workflow-action={rule?.enabled ? 'disable' : 'primary'}
                      className={button + ' text-teal-400'}
                      disabled={busy}
                      aria-label={
                        `${rule
                          ? rule.enabled ? 'Disable' : 'Enable'
                          : 'Create'} ${template.title}`
                      }
                      onClick={() =>
                        rule
                          ? toggleRule(rule)
                          : createRule(template)
                      }
                    >
                      {rule
                        ? rule.enabled ? 'Disable' : 'Enable'
                        : 'Create rule'}
                    </button>
                  </div>
                </article>
              )
            })}
          </section>

          <p className="text-xs opacity-60">
            Rules apply to eligible events after activation.
            Dependency notifications are sent once per rule activation
            for each dependent task.
          </p>

          <HistoryPage
            key={after ?? 'latest'}
            scope={scope}
            after={after}
            onNext={setAfter}
            onFirst={() => setAfter(null)}
          />
        </>
      )}
    </section>
  )
}
