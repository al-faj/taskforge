import { gql } from '@apollo/client'
import { useApolloClient, useQuery } from '@apollo/client/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ASSISTANT_STATUS, ASSISTANT_CONSENT } from '../ai-assistant/assistant.graphql'
import { getSessionVersion } from '../../lib/auth-tokens'
import { forgeAiErrorMessage } from './forgeAiErrorMessage'
import './ForgeAiPanel.css'
import './ForgeConversationAI.css'
import './ForgePremium.css'
import './ForgeAiFoxIdentity.css'

type ForgeMode = 'SUMMARIZE' | 'CATCH_UP' | 'DECISIONS' | 'ASK'

type ForgeScope = 'task' | 'project'
type ProjectCitation = {
  kind: 'GENERAL_MESSAGE' | 'TASK_COMMENT' | 'ANNOUNCEMENT' | 'TASK' | 'PROJECT_METRICS'
  sourceId: string
  taskId: string | null
  parentId: string | null
  label: string
}

type ForgeAnswer = {
  answer: string
  citedCommentIds: string[]
  citations?: ProjectCitation[]
  insufficientContext: boolean
  reviewedMessages: number
  hasEarlierMessages: boolean
  truncatedMessages: boolean
}

const ANALYZE_CONVERSATION = gql`
  mutation AnalyzeForgeConversation(
    $organizationId: ID!
    $projectId: ID!
    $taskId: ID!
    $mode: String!
    $question: String
    $privacyAcknowledged: Boolean!
  ) {
    analyzeForgeConversation(
      organizationId: $organizationId
      projectId: $projectId
      taskId: $taskId
      mode: $mode
      question: $question
      privacyAcknowledged: $privacyAcknowledged
    ) {
      answer
      citedCommentIds
      insufficientContext
      reviewedMessages
      hasEarlierMessages
      truncatedMessages
    }
  }
`

const ANALYZE_PROJECT = gql`
  mutation AnalyzeForgeProject($organizationId: ID!, $projectId: ID!, $mode: String!,
    $question: String, $privacyAcknowledged: Boolean!) {
    analyzeForgeProject(organizationId: $organizationId, projectId: $projectId,
      mode: $mode, question: $question, privacyAcknowledged: $privacyAcknowledged) {
      answer citedCommentIds insufficientContext reviewedMessages hasEarlierMessages truncatedMessages
      citations { kind sourceId taskId parentId label }
    }
  }
`

function citationDestination(organizationId: string, projectId: string, citation: ProjectCitation) {
  const params = new URLSearchParams({ organizationId, projectId })
  if (citation.kind === 'PROJECT_METRICS') {
    params.set('channel', 'general')
  } else if (citation.kind === 'ANNOUNCEMENT') {
    params.set('view', 'announcements')
    params.set('announcementId', citation.sourceId)
  } else if (citation.kind === 'GENERAL_MESSAGE') {
    params.set('channel', 'general')
    params.set('messageId', citation.sourceId)
    if (citation.parentId) params.set('parentMessageId', citation.parentId)
  } else if (citation.taskId) {
    params.set('taskId', citation.taskId)
  }
  return `/discussions?${params.toString()}`
}

const citationKindLabel = {
  GENERAL_MESSAGE: 'General message', TASK_COMMENT: 'Task discussion',
  ANNOUNCEMENT: 'Announcement', TASK: 'Task record', PROJECT_METRICS: 'Project metrics',
} as const

type PreviewComment = {
  id: string
  authorId: string
  content: string
  createdAt: string
  deletedAt: string | null
  pinnedAt: string | null
  author: { id: string; name: string } | null
}

type PreviewResult = {
  taskComments: {
    items: PreviewComment[]
    hasMore: boolean
  }
}

const PREVIEW_MESSAGES = gql`
  query ForgeAiDiscussionPreview($input: TaskCommentsPaginationInput!) {
    taskComments(input: $input) {
      items {
        id
        authorId
        content
        createdAt
        deletedAt
        pinnedAt
        author { id name }
      }
      hasMore
    }
  }
`

function formatTime(dateValue: string): string {
  const date = new Date(dateValue)
  if (Number.isNaN(date.getTime())) return 'Time unavailable'
  return date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

type ForgePanelProps = {
  organizationId: string
  projectName: string
  projectId: string
  taskId?: string
  taskTitle?: string
  onClose: () => void
  onJumpToMessage: (messageId: string) => void
}

export default function ForgeAiPanel(props: ForgePanelProps) {
  const [scope, setScope] = useState<ForgeScope>(props.taskId ? 'task' : 'project')
  const effectiveScope = props.taskId ? scope : 'project'
  return <ForgeAiScopePanel key={`${props.organizationId}:${props.projectId}:${props.taskId ?? ''}:${effectiveScope}`}
    {...props} scope={effectiveScope} onScopeChange={setScope} />
}

function ForgeAiScopePanel({
  organizationId, projectName, projectId, taskId, taskTitle, onClose, onJumpToMessage,
  scope, onScopeChange,
}: ForgePanelProps & { scope: ForgeScope; onScopeChange: (scope: ForgeScope) => void }) {
  const projectScope = scope === 'project'
  const client = useApolloClient()
  const [acknowledged, setAcknowledged] = useState(false)
  const [mode, setMode] = useState<ForgeMode>('SUMMARIZE')
  const [activeTab, setActiveTab] = useState<'assistant' | 'activity'>('assistant')
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [aiError, setAiError] = useState('')
  const [answer, setAnswer] = useState<ForgeAnswer | null>(null)
  const [consentBusy, setConsentBusy] = useState(false)
  const requestCounter = useRef(0)
  useEffect(() => () => { requestCounter.current += 1 }, [])

  const {
    data: statusData,
    loading: statusLoading,
    error: statusError,
    refetch: refetchStatus,
  } = useQuery<{
    aiAssistantStatus: {
      enabled: boolean
      canManageConsent: boolean
    }
  }>(ASSISTANT_STATUS, {
    variables: { organizationId, projectId },
    skip: !organizationId || !projectId,
    fetchPolicy: 'no-cache',
  })
  const status = !statusError ? statusData?.aiAssistantStatus : undefined

  async function enableAssistant() {
    if (!acknowledged || !status?.canManageConsent || consentBusy) return
    const requestId = ++requestCounter.current
    const session = getSessionVersion()
    setConsentBusy(true)
    setAiError('')
    try {
      const value = await client.mutate<{ setAiAssistantConsent: boolean }>({
        mutation: ASSISTANT_CONSENT,
        variables: { organizationId, projectId, enabled: true, privacyAcknowledged: true },
        fetchPolicy: 'no-cache',
      })
      if (!value.data?.setAiAssistantConsent) throw new Error('Consent not saved')
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        await refetchStatus()
        if (requestId === requestCounter.current && session === getSessionVersion()) setAcknowledged(false)
      }
    } catch {
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        setAiError('Could not enable AI processing. Check your administrator permissions.')
      }
    } finally {
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        setConsentBusy(false)
      }
    }
  }

  async function analyze(nextMode: ForgeMode) {
    if (!acknowledged || !status?.enabled || busy || consentBusy) return
    if (nextMode === 'ASK' && !question.trim()) return
    const requestId = ++requestCounter.current
    const session = getSessionVersion()
    setMode(nextMode)
    setBusy(true)
    setAiError('')
    setAnswer(null)
    try {
      const result = await client.mutate<{ analyzeForgeConversation?: ForgeAnswer; analyzeForgeProject?: ForgeAnswer }>({
        mutation: projectScope ? ANALYZE_PROJECT : ANALYZE_CONVERSATION,
        variables: {
          organizationId, projectId, ...(projectScope ? {} : { taskId }), mode: nextMode,
          question: nextMode === 'ASK' ? question.trim() : null,
          privacyAcknowledged: true,
        },
        fetchPolicy: 'no-cache',
      })
      const value = projectScope ? result.data?.analyzeForgeProject : result.data?.analyzeForgeConversation
      if (!value) throw new Error('No analysis returned')
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        setAnswer(value)
      }
    } catch (error) {
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        setAiError(forgeAiErrorMessage(error))
      }
    } finally {
      if (requestId === requestCounter.current && session === getSessionVersion()) {
        setBusy(false)
      }
    }
  }

  const { data, loading, error, refetch } = useQuery<PreviewResult>(PREVIEW_MESSAGES, {
    variables: { input: { organizationId, taskId, first: 10 } },
    skip: projectScope || !organizationId || !taskId,
    fetchPolicy: 'cache-and-network',
  })

  const messages = useMemo(
    () => (data?.taskComments.items ?? []).filter(item => !item.deletedAt),
    [data?.taskComments.items],
  )
  const recent = messages.slice(-4).reverse()
  const participants = new Set(messages.map(item => item.authorId)).size
  const pinned = messages.filter(item => Boolean(item.pinnedAt))
  const availableCount = data?.taskComments.items.length ?? 0
  const isPartial = data?.taskComments.hasMore ?? false

  return (
    <aside className="tf-forge-panel tf-forge-premium-layout-v2" aria-label="Forge AI assistant">
      <header className="tf-forge-header tf-forge-premium-header">
        <div className="tf-forge-heading-wrap">
          <span className="tf-forge-symbol tf-forge-fox-mark" aria-hidden="true"><img src="/taskforge-forge-ai-fox.webp" alt="" decoding="async" /></span>
          <div className="tf-forge-premium-brand">
            <span className="tf-forge-eyebrow">YOUR TEAM'S INTELLIGENCE</span>
            <h2>Forge AI <span className="tf-forge-premium-beta">BETA</span></h2>
          </div>
        </div>
        <button className="tf-forge-icon" type="button" onClick={onClose}
          aria-label="Hide Forge AI panel" title="Hide Forge AI panel">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>

      <div className="tf-forge-premium-tabs" role="tablist" aria-label="Forge AI views">
        <button type="button" role="tab" aria-selected={activeTab === 'assistant'}
          onClick={() => setActiveTab('assistant')}>✦ <span>Assistant</span></button>
        <button type="button" role="tab" aria-selected={activeTab === 'activity'} disabled={projectScope} title={projectScope ? 'Activity preview is available in task-thread mode' : undefined}
          onClick={() => setActiveTab('activity')}>◷ <span>Activity</span></button>
      </div>

      <div className="tf-forge-premium-context" aria-label="Current AI scope">
        <span className="tf-forge-premium-context-kicker"><span aria-hidden="true">#</span> {projectScope ? 'ENTIRE PROJECT' : 'CURRENT TASK THREAD'}</span>
        <strong title={projectScope ? projectName : taskTitle}>{projectScope ? projectName : taskTitle}</strong>
        <label>Analysis scope
          <select aria-label="Forge AI analysis scope" value={scope} disabled={busy || consentBusy}
            onChange={event => onScopeChange(event.target.value === 'task' && taskId ? 'task' : 'project')}>
            <option value="project">Entire project</option>
            {taskId && <option value="task">Current task thread</option>}
          </select>
        </label>
        <span>{projectScope ? 'Bounded project evidence · not exhaustive' : projectName}</span>
      </div>

      <div className="tf-forge-premium-scroll" role="tabpanel" aria-label={activeTab === 'assistant' ? 'AI assistant' : 'Conversation activity'}>
        {activeTab === 'assistant' ? <>
          {statusLoading && !status && <p role="status" className="tf-forge-premium-notice">Checking AI permissions…</p>}
          {statusError && <p role="alert" className="tf-forge-premium-error">AI is currently unavailable. Try again later or view Activity.</p>}
          {status && !status.enabled && <section className="tf-forge-premium-enable-state">
            <span aria-hidden="true">◇</span>
            <h3>AI is off for this project</h3>
            <p>{status.canManageConsent
              ? 'Enable external AI processing for this project, including selected task records, discussions and announcements, after reviewing the consent notice below.'
              : 'Ask a project administrator to enable AI analysis before using the assistant.'}</p>
            {status.canManageConsent && <button type="button" className="tf-forge-ai-enable"
              disabled={!acknowledged || consentBusy} onClick={() => void enableAssistant()}>
              {consentBusy ? 'Enabling…' : 'Enable project AI'}
            </button>}
          </section>}

          {status?.enabled && <section className="tf-forge-premium-tools" aria-label="Conversation quick actions">
            <div className="tf-forge-premium-section-heading"><h3>Quick insights</h3><span>ONE CLICK</span></div>
            <div className="tf-forge-ai-actions tf-forge-premium-actions">
              <button type="button" disabled={!acknowledged || busy} onClick={() => void analyze('SUMMARIZE')}>
                <span className="tf-forge-small-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <path d="M5 6h11M5 11h14M5 16h9"/><path d="m17 15 .7 1.8L19.5 17.5l-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7L17 15Z"/>
                  </svg></span><span>{projectScope ? 'Summarize project' : 'Summarize thread'}</span>
              </button>
              <button type="button" disabled={!acknowledged || busy} onClick={() => void analyze('CATCH_UP')}>
                <span className="tf-forge-small-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <circle cx="12" cy="12" r="8"/><path d="M12 7.5v5l3.5 2"/>
                  </svg></span><span>Last 7 days</span>
              </button>
              <button type="button" disabled={!acknowledged || busy} onClick={() => void analyze('DECISIONS')}>
                <span className="tf-forge-small-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    <path d="M12 3.5 20.5 12 12 20.5 3.5 12 12 3.5Z"/><path d="m8.5 12 2.3 2.3 4.7-4.7"/>
                  </svg></span><span>Key decisions</span>
              </button>
            </div>
          </section>}

          {busy && <div className="tf-forge-premium-thinking" role="status">
            <span className="tf-forge-premium-spinner" aria-hidden="true" />
            <div><strong>{projectScope ? 'Analyzing project evidence' : 'Analyzing this conversation'}</strong><p>Checking relevant messages and evidence…</p></div>
          </div>}
          {aiError && <p role="alert" className="tf-forge-premium-error">{aiError}</p>}
          {answer && <section className="tf-forge-premium-result" aria-live="polite" aria-label="Forge AI response">
            <div className="tf-forge-premium-result-heading">
              <span className="tf-forge-premium-result-symbol tf-forge-result-fox-mark" aria-hidden="true"><img src="/taskforge-forge-ai-fox.webp" alt="" loading="lazy" /></span>
              <div><small>FORGE AI RESULT</small><h3>{mode === 'SUMMARIZE' ? (projectScope ? 'Project summary' : 'Conversation summary') : mode === 'CATCH_UP' ? 'Your 7-day recap' : mode === 'DECISIONS' ? 'Key decisions' : 'Answer'}</h3></div>
            </div>
            <div className="tf-forge-premium-result-content">{answer.answer}</div>
            <div className="tf-forge-premium-evidence">
              <span>↳ {answer.reviewedMessages} {projectScope ? 'evidence item' : 'message'}{answer.reviewedMessages === 1 ? '' : 's'} reviewed</span>
              {answer.insufficientContext && <span>• Limited evidence</span>}
              {answer.hasEarlierMessages && <span>• {projectScope ? 'Additional records excluded' : 'Earlier history excluded'}</span>}
              {answer.truncatedMessages && <span>• {projectScope ? 'Some evidence shortened' : 'Long messages shortened'}</span>}
            </div>
            {projectScope && !!answer.citations?.length && <div className="tf-forge-premium-sources">
              <h4>Supporting evidence <span>{answer.citations.length}</span></h4>
              <div>{answer.citations.map((citation, index) => <Link
                key={`${citation.kind}:${citation.sourceId}`}
                to={citationDestination(organizationId, projectId, citation)} onClick={onClose}
                title={citation.kind === 'TASK_COMMENT' ? 'Open task discussion; older messages may require loading' : 'Open original context'}>
                {index + 1}. {citationKindLabel[citation.kind]} · {citation.label}
              </Link>)}</div>
              <p>Links open the source context. Older discussion messages may need to be loaded.</p>
            </div>}
            {!projectScope && answer.citedCommentIds.length > 0 && <div className="tf-forge-premium-sources">
              <h4>Supporting messages <span>{answer.citedCommentIds.length}</span></h4>
              <div>{answer.citedCommentIds.map((id, index) => <button
                type="button" key={id} onClick={() => onJumpToMessage(id)}
                title="Jump to original message if it is loaded in this thread">
                Source {index + 1} <span aria-hidden="true">↗</span>
              </button>)}</div>
              <p>Older sources may need their discussion page loaded before jumping.</p>
            </div>}
          </section>}
          {!answer && !busy && status?.enabled && !aiError && <div className="tf-forge-premium-empty">
            <div className="tf-forge-premium-empty-symbol tf-forge-empty-fox-mark" aria-hidden="true"><img src="/taskforge-forge-ai-fox.webp" alt="" loading="lazy" /></div>
            <strong>Find clarity in the conversation</strong>
            <p>{projectScope ? 'Summarize selected project updates, decisions, task status and blockers, or ask a question.' : "Summarize this thread, surface decisions, or ask a question grounded in your team's messages."}</p>
            <span>Answers reference original messages where evidence is available.</span>
          </div>}
        </> : <>
          <section className="tf-forge-premium-activity-heading">
            <h3>Conversation activity</h3>
            <button className="tf-forge-icon tf-forge-refresh" type="button"
              aria-label="Refresh conversation preview" title="Refresh preview" disabled={loading}
              onClick={() => void refetch().catch(() => {})}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.4 9a7 7 0 0 1 12.1-2L20 9M4 15l1.5 2a7 7 0 0 0 12.1-2"/></svg>
            </button>
          </section>
          {loading && !data && <p role="status" className="tf-forge-premium-notice">Loading recent messages…</p>}
          {error && <p role="alert" className="tf-forge-premium-error">Could not load the conversation preview.</p>}
          {data && !error && <>
            <div className="tf-forge-stats tf-forge-premium-stats">
              <div><strong>{availableCount}{isPartial ? '+' : ''}</strong><span>In preview</span></div>
              <div><strong>{participants}</strong><span>People</span></div>
              <div><strong>{pinned.length}</strong><span>Pinned</span></div>
            </div>
            <p className="tf-forge-premium-preview-note">{isPartial
              ? 'Preview shows a limited set of messages, not the full thread.'
              : 'Stats reflect messages loaded in this preview.'}</p>
          </>}
          <div className="tf-forge-premium-activity-list">
            <div className="tf-forge-premium-section-heading"><h3>Recent messages</h3><span>{recent.length}</span></div>
            {!loading && !error && recent.length === 0 && <p className="tf-forge-premium-preview-note">No messages in this preview.</p>}
            {recent.map(item => <button className="tf-forge-message" type="button" key={item.id}
              onClick={() => onJumpToMessage(item.id)} title="Jump to message if loaded">
              <span className="tf-forge-message-top"><strong>{item.author?.name || 'Team member'}</strong><time dateTime={item.createdAt}>{formatTime(item.createdAt)}</time></span>
              <span className="tf-forge-message-content">{item.content}</span>
              <span className="tf-forge-jump">View in discussion ↗</span>
            </button>)}
          </div>
        </>}
      </div>

      {activeTab === 'assistant' && <footer className="tf-forge-premium-composer">
        {status && <label className="tf-forge-ai-consent tf-forge-premium-consent">
          <input type="checkbox" checked={acknowledged} disabled={busy || consentBusy}
            onChange={event => {
              setAcknowledged(event.target.checked)
              if (!event.target.checked) setAnswer(null)
            }} />
          <span>{status.canManageConsent && !status.enabled ? 'I approve project AI processing of task metrics, selected task records, General messages, task discussions and announcements by ' : `I agree to send my question and ${projectScope ? 'project task metrics, selected task records, General messages, task discussions and announcements' : 'selected thread messages'} to `}<strong>Google Gemini</strong> for analysis.</span>
        </label>}
        {status?.enabled && <>
          <label className="tf-forge-ai-question-label" htmlFor="tf-forge-ai-question">Ask Forge AI</label>
          <div className="tf-forge-premium-input-shell">
            <textarea id="tf-forge-ai-question" className="tf-forge-ai-question" rows={2} maxLength={1000}
              placeholder={projectScope ? 'Ask about this project…' : "Ask about this task's discussion…"} value={question} disabled={busy}
              onChange={event => setQuestion(event.target.value)}
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.repeat) {
                  event.preventDefault()
                  void analyze('ASK')
                }
              }} />
            <button className="tf-forge-ai-ask" type="button" aria-label="Ask Forge AI"
              disabled={!acknowledged || busy || !question.trim()}
              onClick={() => void analyze('ASK')}>{busy && mode === 'ASK' ? '…' : '➤'}</button>
          </div>
          <small>Ctrl/⌘ + Enter to ask · {projectScope ? 'Up to 79 selected records + project metrics · 80 total' : 'Only this task thread · Up to 80 messages'}</small>
        </>}
        {!status?.enabled && <small>External AI processing requires project approval and your acknowledgment.</small>}
      </footer>}
    </aside>
  )
}
