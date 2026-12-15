import './AiAssistantPremium.css'
import { useEffect, useRef, useState } from 'react'
import { useApolloClient, useQuery } from '@apollo/client/react'
import { getSessionVersion } from '../../lib/auth-tokens'

import {
  ASSISTANT_STATUS,
  ASSISTANT_TASKS,
  ASSISTANT_CONSENT,
  ASSISTANT_INDEX,
  ASSISTANT_PROJECT_INDEX,
  type AssistantIndexBatch,
  ASSISTANT_INDEX_STATUS,
  ASK_ASSISTANT,
  type AssistantStatus,
  type AssistantAnswer,
  type AssistantTaskPage,
  type AssistantJob,
} from './assistant.graphql'

interface Scope {
  organizationId: string
  projectId: string
}

const button = 'cursor-pointer rounded-xl border border-white/10 px-4 py-2 text-sm transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40'

const inputClass = 'w-full rounded-xl border border-white/10 bg-[var(--app-surface)] p-3 text-[var(--app-text)] outline-none focus:border-teal-500'

function useRequestGuard() {
  const mounted = useRef(false)
  const locked = useRef(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function run(
    action: (valid: () => boolean) => Promise<void>,
  ) {
    if (locked.current) return

    locked.current = true
    const session = getSessionVersion()

    const valid = () =>
      mounted.current && session === getSessionVersion()

    setBusy(true)
    setError('')

    try {
      await action(valid)
    } catch {
      if (valid()) {
        setError(
          'Request could not be completed. Check access, usage limits or service availability.',
        )
      }
    } finally {
      locked.current = false
      if (valid()) setBusy(false)
    }
  }

  return { busy, error, run }
}

function AssistantWorkspace({
  scope,
  canIndex,
}: {
  scope: Scope
  canIndex: boolean
}) {
  const client = useApolloClient()

  const { busy, error, run } = useRequestGuard()

  const [acknowledged, setAcknowledged] = useState(false)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null)

  const [tasks, setTasks] = useState<AssistantTaskPage | null>(null)
  const [taskId, setTaskId] = useState('')
  const [job, setJob] = useState<AssistantJob | null>(null)
  const [batch, setBatch] = useState<AssistantIndexBatch | null>(null)


  function loadTasks(after: string | null = null) {
    void run(async valid => {
      const result = await client.query<{
        aiAssistantTasks: AssistantTaskPage
      }>({
        query: ASSISTANT_TASKS,
        variables: { ...scope, after },
        fetchPolicy: 'no-cache',
      })

      const page = result.data?.aiAssistantTasks

      if (!page) throw new Error('Missing task page')

      if (valid()) {
        setTasks(page)
        setTaskId('')
      }
    })
  }

  function indexTask() {
    if (!acknowledged || !taskId || !canIndex) return

    setJob(null)
    setAnswer(null)

    void run(async valid => {
      const result = await client.mutate<{
        requestAiAssistantIndex: AssistantJob
      }>({
        mutation: ASSISTANT_INDEX,
        variables: {
          ...scope,
          taskId,
          privacyAcknowledged: true,
        },
        fetchPolicy: 'no-cache',
      })

      const value = result.data?.requestAiAssistantIndex

      if (!value) throw new Error('Missing indexing job')

      if (valid()) setJob(value)
    })
  }

  function indexProjectPage() {
    if (!acknowledged || !canIndex) return

    setAnswer(null)

    void run(async valid => {
      const result = await client.mutate<{
        requestAiAssistantProjectIndex: AssistantIndexBatch
      }>({
        mutation: ASSISTANT_PROJECT_INDEX,
        variables: {
          ...scope,
          privacyAcknowledged: true,
          after: batch?.hasMore ? batch.nextCursor : null,
        },
        fetchPolicy: 'no-cache',
      })

      const value = result.data?.requestAiAssistantProjectIndex

      if (!value) throw new Error('Missing indexing batch')

      if (valid()) setBatch(value)
    })
  }

  function refreshJob() {
    if (!job) return

    void run(async valid => {
      const result = await client.query<{
        aiAssistantIndexStatus: AssistantJob
      }>({
        query: ASSISTANT_INDEX_STATUS,
        variables: {
          ...scope,
          jobId: job.jobId,
        },
        fetchPolicy: 'no-cache',
      })

      const value = result.data?.aiAssistantIndexStatus

      if (!value) throw new Error('Missing job status')

      if (valid()) setJob(value)
    })
  }

  function ask() {
    if (
      !acknowledged ||
      !question.trim() ||
      question.length > 1000
    ) return

    setAnswer(null)

    void run(async valid => {
      const result = await client.mutate<{
        askAiAssistant: AssistantAnswer
      }>({
        mutation: ASK_ASSISTANT,
        variables: {
          ...scope,
          question: question.trim(),
          privacyAcknowledged: true,
        },
        fetchPolicy: 'no-cache',
      })

      const value = result.data?.askAiAssistant

      if (!value) throw new Error('Missing assistant answer')

      if (valid()) setAnswer(value)
    })
  }

  return (
    <div className="space-y-5" data-tf-dismiss-busy={busy} data-tf-dismiss-dirty={Boolean(question || acknowledged || taskId)}>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 cursor-pointer accent-teal-500"
          checked={acknowledged}
          disabled={busy}
          onChange={event => {
            setAcknowledged(event.target.checked)
            if (!event.target.checked) setAnswer(null)
          }}
        />
        <span>
          I acknowledge that my question and relevant project
          information may be sent to Google Gemini.
          Do not include secrets or confidential information.
        </span>
      </label>

      {canIndex && (
        <section className="tf-assistant-card tf-assistant-knowledge space-y-3 rounded-2xl border border-white/10 p-4">
          <h3 className="font-medium">Project knowledge</h3>

          <p className="text-sm opacity-70">
            Index a task to make its content available for semantic search.
            Reindex it after changes.
          </p>

          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() => loadTasks()}
          >
            Load project tasks
          </button>

          <button
            type="button"
            className={button}
            disabled={busy || !acknowledged}
            data-tf-assistant-primary="true"
            onClick={indexProjectPage}
          >
            {batch?.paused
              ? 'Resume project indexing'
              : batch?.hasMore
                ? 'Index next 5 tasks'
                : 'Index project tasks (5 at a time)'}
          </button>

          {batch && (
            <div className="tf-assistant-jobs space-y-2 text-sm">
              <p role="status">
                {batch.jobs.length} indexing requests accepted.
                {batch.paused
                  ? ' Paused. Check usage limits or service availability.'
                  : batch.hasMore
                    ? ' More tasks remain.'
                    : ' End of project task list reached.'}
              </p>

              {batch.jobs.map(item => (
                <button
                  key={item.jobId}
                  type="button"
                  disabled={busy}
                  className={button}
                  onClick={() => setJob(item)}
                >
                  Inspect job {item.taskId.slice(0, 8)}
                </button>
              ))}
            </div>
          )}

          {tasks && (
            <>
              <select
                aria-label="Task to index"
                className={inputClass + ' cursor-pointer'}
                value={taskId}
                disabled={busy}
                onChange={event => setTaskId(event.target.value)}
              >
                <option value="">Select a task</option>

                {tasks.items.map(task => (
                  <option key={task.id} value={task.id}>
                    {task.title}
                  </option>
                ))}
              </select>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={button}
                  disabled={busy || !taskId || !acknowledged}
                  data-tf-assistant-primary="true"
                  onClick={indexTask}
                >
                  Index selected task
                </button>

                {tasks.hasMore && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => loadTasks(tasks.nextCursor)}
                  >
                    Next tasks
                  </button>
                )}
              </div>
            </>
          )}

          {job && (
            <div className="flex flex-wrap items-center gap-3">
              <span role="status">
                Indexing: {job.state}
              </span>

              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={refreshJob}
              >
                Refresh status
              </button>
            </div>
          )}
        </section>
      )}

      <section className="tf-assistant-card tf-assistant-question space-y-3">
        <h3 className="font-medium">Ask about this project</h3>

        <div className="flex flex-wrap gap-2">
          {[
            'Why is the project delayed?',
            'Which tasks are blocked?',
            'What should we prioritize?',
            'Summarize project progress.',
          ].map(text => (
            <button
              key={text}
              type="button"
              disabled={busy}
              className={button}
              data-tf-assistant-suggestion="true"
              onClick={() => setQuestion(text)}
            >
              {text}
            </button>
          ))}
        </div>

        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault()
            ask()
          }}
        >
          <textarea
            aria-label="Your project question"
            placeholder="Ask a question about your project…"
            className={inputClass + ' min-h-28 resize-y'}
            maxLength={1000}
            disabled={busy}
            value={question}
            onChange={event => setQuestion(event.target.value)}
          />

          <div className="flex items-center justify-between">
            <span className="text-xs opacity-60">
              {question.length}/1000
            </span>

            <button
              data-tf-assistant-primary="true"
              type="submit"
              className="cursor-pointer rounded-xl bg-teal-500 px-5 py-3 text-sm font-semibold text-black disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy || !acknowledged || !question.trim()}
            >
              {busy ? 'Processing…' : 'Ask AI Assistant'}
            </button>
          </div>
        </form>
      </section>

      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}

      {acknowledged && answer && (
        <section className="tf-assistant-card tf-assistant-response space-y-4 rounded-2xl border border-teal-500/20 p-5">
          <h3 className="font-semibold text-teal-400">
            Assistant response
          </h3>

          <p className="whitespace-pre-wrap break-words text-sm leading-7">
            {answer.answer}
          </p>

          {answer.insufficientContext && (
            <p className="rounded-xl bg-amber-500/10 p-3 text-sm text-amber-400">
              Limited project evidence. Index or refresh relevant tasks
              before relying on this answer.
            </p>
          )}

          <h4 className="text-sm font-semibold">
            Verified task statistics
          </h4>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              ['Total tasks', answer.metrics.total],
              ['Completed', answer.metrics.completed],
              ['Overdue', answer.metrics.overdue],
              ['Blocked', answer.metrics.blocked],
              ['In progress', answer.metrics.inProgress],
              ['Tasks completed', `${answer.metrics.completionPercentage}%`],
            ].map(([label, value]) => (
              <div key={label} data-tf-metric={label} className="tf-assistant-metric rounded-xl bg-white/5 p-3">
                <div className="text-xs opacity-70">{label}</div>
                <div className="mt-1 text-xl font-semibold">{value}</div>
              </div>
            ))}
          </div>

          <p className="text-xs opacity-60">
            Statistics include tasks and subtasks.
            The AI answer may be incomplete or inaccurate.
          </p>

          <h4 className="text-sm font-semibold">Referenced tasks</h4>

          {answer.citedTaskIds.length ? (
            <ul className="tf-assistant-citations space-y-1 text-xs">
              {answer.citedTaskIds.map(id => (
                <li key={id} className="break-all">
                  {tasks?.items.find(task => task.id === id)?.title ?? id}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm opacity-60">No task citations.</p>
          )}

          <p className="text-xs opacity-60">
            Retrieved chunks: {answer.retrievedChunks}.
            Outdated candidates excluded: {answer.staleCandidates}.
          </p>
        </section>
      )}
    </div>
  )
}

export default function AiAssistantPanel({
  organizationId,
  projectId,
}: Scope) {
  const client = useApolloClient()

  const scope = { organizationId, projectId }

  const [acknowledged, setAcknowledged] = useState(false)

  const { busy, error: actionError, run } = useRequestGuard()

  const { data, loading, error, refetch } = useQuery<{
    aiAssistantStatus: AssistantStatus
  }>(ASSISTANT_STATUS, {
    variables: scope,
    fetchPolicy: 'no-cache',
    pollInterval: 15000,
    notifyOnNetworkStatusChange: false,
  })

  const status = !error ? data?.aiAssistantStatus : undefined

  function changeConsent(enabled: boolean) {
    if (!status?.canManageConsent) return
    if (enabled && !acknowledged) return

    void run(async valid => {
      const result = await client.mutate<{
        setAiAssistantConsent: boolean
      }>({
        mutation: ASSISTANT_CONSENT,
        variables: {
          ...scope,
          enabled,
          privacyAcknowledged: enabled && acknowledged,
        },
        fetchPolicy: 'no-cache',
      })

      if (!result.data?.setAiAssistantConsent) {
        throw new Error('Consent update failed')
      }

      if (valid()) {
        setAcknowledged(false)
        await refetch()
      }
    })
  }

  return (
    <section className="tf-assistant space-y-5 text-[var(--app-text)]" data-tf-dismiss-busy={busy} data-tf-dismiss-dirty={acknowledged}>
      <header>
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-400">
          Project intelligence
        </p>
        <h2 className="mt-2 text-xl font-semibold">AI Assistant</h2>
        <p className="mt-2 text-sm opacity-70">
          Ask questions using your project knowledge and verified task data.
        </p>
      </header>

      {loading && !status && (
        <p role="status">Checking project permissions…</p>
      )}

      {error && (
        <p role="alert">AI Assistant is unavailable for this project.</p>
      )}

      {actionError && <p role="alert">{actionError}</p>}

      {status && !status.enabled && (
        <div className="tf-assistant-card space-y-4 rounded-2xl border border-white/10 p-5">
          <p>External AI processing is disabled for this project.</p>

          {status.canManageConsent ? (
            <>
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 cursor-pointer accent-teal-500"
                  checked={acknowledged}
                  disabled={busy}
                  onChange={event =>
                    setAcknowledged(event.target.checked)
                  }
                />
                I authorize relevant project data to be processed
                by Google Gemini for this assistant.
              </label>

              <button
                type="button"
                className={button}
                disabled={busy || !acknowledged}
                data-tf-assistant-primary="true"
                onClick={() => changeConsent(true)}
              >
                Enable AI Assistant
              </button>
            </>
          ) : (
            <p className="text-sm opacity-70">
              Ask your organization administrator to enable it.
            </p>
          )}
        </div>
      )}

      {status?.enabled && (
        <>
          {status.canManageConsent && (
            <button
              type="button"
              className={button + ' text-rose-400'}
              disabled={busy}
              data-tf-assistant-danger="true"
              onClick={() => changeConsent(false)}
            >
              Disable AI Assistant and delete embeddings
            </button>
          )}

          {!busy && (
            <AssistantWorkspace
              scope={scope}
              canIndex={status.canIndex}
            />
          )}
        </>
      )}
    </section>
  )
}
