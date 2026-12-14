import { gql } from '@apollo/client'
import { useApolloClient, useMutation, useQuery } from '@apollo/client/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { FormEvent, KeyboardEvent } from 'react'
import { Avatar } from '../../components/Avatar'
import { isCommentSendKey } from '../../lib/comment-send-key'
import './ProjectGeneral.css'
import './ThreadReplyContext.css'
import { GeneralMentionPicker, GeneralMentionText } from './GeneralMentions'
import { useGeneralMentions } from './use-general-mentions'
import { shouldGroupAdjacentMessages } from './message-grouping'
import { AttachmentComposer, AttachmentList } from './DiscussionAttachments'
import { useDiscussionAttachments, useDiscussionFileList } from './use-discussion-attachments'
import type { Scope } from './discussion-attachment-api'

export type GeneralMessage = {
  id: string
  authorId: string
  content: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  pinnedAt: string | null
  parentId: string | null
  mentionedUserIds: string[]
  replyCount: number
  author: { id: string; name: string }
}
type GeneralPage = { items: GeneralMessage[]; hasMore: boolean; nextCursor: string | null }
type GeneralResult = { projectGeneralMessages: GeneralPage }
type GeneralInput = { organizationId: string; projectId: string; first: number; after?: string; parentMessageId?: string }

const GENERAL_MESSAGES = gql`
  query ProjectGeneralMessages($input: ProjectGeneralMessagesInput!) {
    projectGeneralMessages(input: $input) {
      items { id authorId content createdAt updatedAt deletedAt pinnedAt parentId mentionedUserIds replyCount author { id name } }
      hasMore nextCursor
    }
  }
`
const CREATE_GENERAL_MESSAGE = gql`
  mutation CreateProjectGeneralMessage($input: CreateProjectGeneralMessageInput!) {
    createProjectGeneralMessage(input: $input) { id }
  }
`
const GENERAL_PINS = gql`
  query ProjectGeneralPinnedMessages($organizationId: ID!, $projectId: ID!) {
    projectGeneralPinnedMessages(organizationId: $organizationId, projectId: $projectId) {
      id authorId content createdAt updatedAt deletedAt pinnedAt author { id name }
    }
  }
`
const SET_GENERAL_PIN = gql`
  mutation SetProjectGeneralMessagePin($organizationId: ID!, $projectId: ID!, $messageId: ID!, $pinned: Boolean!) {
    setProjectGeneralMessagePin(organizationId: $organizationId, projectId: $projectId, messageId: $messageId, pinned: $pinned) {
      id pinnedAt
    }
  }
`
const DELETE_GENERAL_MESSAGE = gql`
  mutation DeleteProjectGeneralMessage($organizationId: ID!, $projectId: ID!, $messageId: ID!) {
    deleteProjectGeneralMessage(organizationId: $organizationId, projectId: $projectId, messageId: $messageId)
  }
`

function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}


export function GeneralReplyThread({ organizationId, projectId, parent, userId, canModerate, onChanged }: {
  organizationId: string
  projectId: string
  parent: GeneralMessage
  userId: string
  canModerate: boolean
  onChanged: () => void
}) {
  const client = useApolloClient()
  const [draft, setDraft] = useState('')
  const attachmentScope: Scope = { organizationId, projectId, kind: 'GENERAL' }
  const attachments = useDiscussionAttachments(attachmentScope, userId)
  const {
    inputRef: mentionInputRef,
    change: changeMentionDraft,
    keyDown: mentionKeyDown,
    pick: pickMention,
    options: mentionOptions,
    active: activeMention,
    loading: mentionsLoading,
    mentionedUserIds,
    candidates: mentionCandidates,
    reset: resetMentions,
  } = useGeneralMentions({ organizationId, projectId, draft, setDraft })
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [older, setOlder] = useState<GeneralMessage[]>([])
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined)
  const [olderHasMore, setOlderHasMore] = useState<boolean | undefined>(undefined)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const sending = useRef(false)
  const input: GeneralInput = { organizationId, projectId, parentMessageId: parent.id, first: 30 }
  const { data, loading, error, refetch } = useQuery<GeneralResult, { input: GeneralInput }>(GENERAL_MESSAGES, {
    variables: { input }, fetchPolicy: 'cache-and-network', pollInterval: 15000,
  })
  const [createReply, createState] = useMutation(CREATE_GENERAL_MESSAGE)
  const [removeReply, removeState] = useMutation(DELETE_GENERAL_MESSAGE)
  const page = data?.projectGeneralMessages
  const replies = useMemo(() => {
    const unique = new Map<string, GeneralMessage>()
    for (const item of [...older, ...(page?.items ?? [])]) unique.set(item.id, item)
    return Array.from(unique.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )
  }, [older, page?.items])
  const replyFiles = useDiscussionFileList(attachmentScope, replies.filter(item => !item.deletedAt).map(item => item.id))
  const hasMore = olderHasMore ?? page?.hasMore ?? false
  const cursor = olderCursor === undefined ? page?.nextCursor : olderCursor

  async function loadOlderReplies() {
    if (!cursor || !hasMore || loadingOlder) return
    setLoadingOlder(true)
    setNotice(null)
    try {
      const response = await client.query<GeneralResult, { input: GeneralInput }>({
        query: GENERAL_MESSAGES, variables: { input: { ...input, after: cursor } },
        fetchPolicy: 'network-only',
      })
      const nextPage = response.data?.projectGeneralMessages
      if (!nextPage) throw new Error('No page returned')
      setOlder(existing => [...nextPage.items, ...existing])
      setOlderCursor(nextPage.nextCursor)
      setOlderHasMore(nextPage.hasMore)
    } catch {
      setNotice('Could not load older replies. Please retry.')
    } finally {
      setLoadingOlder(false)
    }
  }

  async function submitReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = draft.trim()
    if ((!content && !attachments.files.length) || attachments.busy || parent.deletedAt || sending.current || createState.loading || content.length > 5000) return
    sending.current = true
    setNotice(null)
    try {
      const attachmentIds = attachments.files.length ? await attachments.prepare() : []
      await createReply({ variables: { input: { organizationId, projectId, parentId: parent.id, content, mentionedUserIds, ...(attachmentIds.length ? { attachmentIds } : {}) } } })
      attachments.clear()
      // Clear immediately after successful mutation: a failed refetch cannot cause a duplicate post.
      setDraft('')
      resetMentions()
      try { await refetch(); onChanged() }
      catch { setNotice('Reply posted, but messages could not refresh. Try reopening this thread.') }
    } catch {
      setNotice('Could not send reply. Check project access or retry.')
    } finally {
      sending.current = false
    }
  }

  async function deleteReply(id: string) {
    if (removeState.loading) return
    setNotice(null)
    try {
      await removeReply({ variables: { organizationId, projectId, messageId: id } })
      setConfirmId(null)
      setOlder(items => items.map(item => item.id === id ? {
        ...item, content: '[Message removed]', deletedAt: new Date().toISOString(),
      } : item))
      try { await refetch() } catch { setNotice('Reply removed, but the list did not refresh.') }
    } catch {
      setNotice('Could not remove reply. Please retry.')
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionKeyDown(event)) return
    if (event.nativeEvent.isComposing || event.key === 'Process') return
    if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return }
    if (isCommentSendKey({ key: event.key, shiftKey: event.shiftKey,
      altKey: event.altKey, repeat: event.repeat, isComposing: event.nativeEvent.isComposing })) {
      event.preventDefault()
      if ((draft.trim() || attachments.files.length) && !attachments.busy && !sending.current && !createState.loading) event.currentTarget.form?.requestSubmit()
    }
  }

  return <section className="tf-general-thread" id={`tf-general-thread-${parent.id}`}
    aria-label={`Replies to ${parent.author.name}`}>
    <div className="tf-general-thread-heading">Replies to {parent.author.name} · {parent.replyCount}</div>
    <div className="tf-general-parent-context" title={parent.deletedAt ? 'Message removed' : parent.content}>
      <span>↳ Original message</span>
      <small>{parent.deletedAt ? 'Message removed' : parent.content.replace(/\s+/g, ' ').slice(0, 130)}</small>
    </div>
    {hasMore && <button className="tf-general-load" type="button"
      disabled={loadingOlder} onClick={() => void loadOlderReplies()}>
      {loadingOlder ? 'Loading…' : 'Load older replies'}
    </button>}
    {loading && !page && <p className="tf-general-thread-hint">Loading replies…</p>}
    {error && <p className="tf-general-error" role="alert">Could not load replies. Please retry.</p>}
    {!loading && !error && replies.length === 0 && <p className="tf-general-thread-hint">No replies yet. Start this thread.</p>}
    {replies.map(reply => <article key={reply.id} className="tf-general-thread-reply">
      <Avatar userId={reply.author.id} name={reply.author.name} className="tf-general-thread-avatar" />
      <div className="tf-general-message-body">
        <div className="tf-general-message-meta"><strong>{reply.author.name}</strong>
          <time dateTime={reply.createdAt}>{formatTime(reply.createdAt)}</time></div>
        <p className={reply.deletedAt ? 'tf-general-removed' : 'tf-general-text'}><GeneralMentionText content={reply.content} mentionedUserIds={reply.mentionedUserIds} candidates={mentionCandidates} /></p>
        {!reply.deletedAt && <AttachmentList scope={attachmentScope} items={replyFiles.rows.filter(item => item.parentId === reply.id)} />}
        {!reply.deletedAt && (reply.authorId === userId || canModerate) && (
          confirmId === reply.id ? <div className="tf-general-confirm" role="group" aria-label="Remove reply confirmation">
            <span>Delete this reply?</span>
            <button type="button" disabled={removeState.loading} onClick={() => void deleteReply(reply.id)}>Delete</button>
            <button type="button" onClick={() => setConfirmId(null)}>Cancel</button>
          </div> : <button type="button" className="tf-general-remove" onClick={() => setConfirmId(reply.id)}>Delete reply</button>
        )}
      </div>
    </article>)}
    {replyFiles.failed && <p className="tf-general-error" role="status">Attachments could not be loaded.</p>}
    {notice && <p className="tf-general-error" role="alert">{notice}</p>}
    {!parent.deletedAt && <form className="tf-general-thread-compose" onSubmit={event => void submitReply(event)}>
      <label htmlFor={`tf-general-reply-${parent.id}`}>Reply to {parent.author.name}</label>
      <textarea id={`tf-general-reply-${parent.id}`} rows={1} maxLength={5000}
        ref={mentionInputRef} disabled={attachments.busy || createState.loading} value={draft} onChange={event => changeMentionDraft(event.target.value, event.target.selectionStart)} onKeyDown={onKeyDown}
        placeholder="Write a reply…" />
      <GeneralMentionPicker options={mentionOptions} active={activeMention}
        loading={mentionsLoading} onPick={pickMention} />
      <AttachmentComposer draft={attachments} disabled={createState.loading} />
      <div className="tf-general-toolbar">
        <span>Enter to send · Shift+Enter for a new line</span>
        <button type="submit" disabled={(!draft.trim() && !attachments.files.length) || attachments.busy || createState.loading}>
          {createState.loading ? 'Sending…' : 'Reply ↗'}
        </button>
      </div>
    </form>}
  </section>
}

export default function ProjectGeneral({ organizationId, projectId, projectName, userId, role,
  onOpenThread, activeThreadId, refreshSignal = 0 }: {
  organizationId: string
  projectId: string
  projectName: string
  userId: string
  role?: 'ADMIN' | 'MANAGER' | 'EMPLOYEE'
  onOpenThread?: (message: GeneralMessage) => void
  activeThreadId?: string | null
  refreshSignal?: number
}) {
  const client = useApolloClient()
  const [urlParams] = useSearchParams()
  const messageFocusId = urlParams.get('parentMessageId') ?? urlParams.get('messageId')
  const lastFocused = useRef('')
  const olderFocusLoads = useRef({ scope: '', attempts: 0 })
  const [draft, setDraft] = useState('')
  const attachmentScope: Scope = { organizationId, projectId, kind: 'GENERAL' }
  const attachments = useDiscussionAttachments(attachmentScope, userId)
  const {
    inputRef: mentionInputRef,
    change: changeMentionDraft,
    keyDown: mentionKeyDown,
    pick: pickMention,
    options: mentionOptions,
    active: activeMention,
    loading: mentionsLoading,
    mentionedUserIds,
    candidates: mentionCandidates,
    reset: resetMentions,
  } = useGeneralMentions({ organizationId, projectId, draft, setDraft })
  const [oldMessages, setOldMessages] = useState<GeneralMessage[]>([])
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined)
  const [olderHasMore, setOlderHasMore] = useState<boolean | undefined>(undefined)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [errorNotice, setErrorNotice] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [showPins, setShowPins] = useState(false)
  const [openThreadId, setOpenThreadId] = useState<string | null>(null)
  const sending = useRef(false)
  const { data, loading, error, refetch } = useQuery<GeneralResult, { input: GeneralInput }>(GENERAL_MESSAGES, {
    variables: { input: { organizationId, projectId, first: 30 } },
    skip: !organizationId || !projectId || !userId,
    fetchPolicy: 'cache-and-network',
    pollInterval: 15000,
  })
  const [createMessage, createState] = useMutation(CREATE_GENERAL_MESSAGE)
  const [deleteMessage, deleteState] = useMutation(DELETE_GENERAL_MESSAGE)
  const [setPinMutation, pinState] = useMutation(SET_GENERAL_PIN)
  const { data: pinData, refetch: refetchPins } = useQuery<{ projectGeneralPinnedMessages: GeneralMessage[] }>(GENERAL_PINS, {
    variables: { organizationId, projectId },
    skip: !organizationId || !projectId || !userId,
    fetchPolicy: 'cache-and-network',
    pollInterval: 15000,
  })
  const pins = pinData?.projectGeneralPinnedMessages ?? []
  const canModerate = role === 'ADMIN' || role === 'MANAGER'
  const page = data?.projectGeneralMessages
  const more = olderHasMore ?? page?.hasMore ?? false
  const cursor = olderCursor === undefined ? page?.nextCursor : olderCursor
  // When the right-side thread posts a reply, refresh root reply counters.
  useEffect(() => { if (refreshSignal > 0) void refetch() }, [refreshSignal, refetch])
  const messages = useMemo(() => {
    const unique = new Map<string, GeneralMessage>()
    for (const message of [...oldMessages, ...(page?.items ?? [])]) unique.set(message.id, message)
    return Array.from(unique.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )
  }, [oldMessages, page?.items])
  const messageFiles = useDiscussionFileList(attachmentScope, messages.filter(item => !item.deletedAt).map(item => item.id))
  const loadOlder = useCallback(async () => {
    if (!more || !cursor || loadingOlder) return
    setLoadingOlder(true)
    setErrorNotice(null)
    try {
      const response = await client.query<GeneralResult, { input: GeneralInput }>({
        query: GENERAL_MESSAGES,
        variables: { input: { organizationId, projectId, first: 30, after: cursor } },
        fetchPolicy: 'network-only',
      })
      const olderPage = response.data?.projectGeneralMessages
      if (!olderPage) throw new Error('No page returned')
      setOldMessages(previous => [...olderPage.items, ...previous])
      setOlderCursor(olderPage.nextCursor)
      setOlderHasMore(olderPage.hasMore)
    } catch {
      setErrorNotice('Could not load older messages. Please retry.')
    } finally {
      setLoadingOlder(false)
    }
  }, [client, cursor, loadingOlder, more, organizationId, projectId])

  // Discussion notification links open the authorized channel, then focus
  // a loaded root message (or bounded older pages) and its reply panel.
  useEffect(() => {
    if (!messageFocusId || !organizationId || !projectId || !page) return
    const scope = `${organizationId}:${projectId}:${messageFocusId}`
    const selected = messages.find(item => item.id === messageFocusId)
    if (selected) {
      if (lastFocused.current === scope) return
      lastFocused.current = scope
      if (urlParams.get('parentMessageId')) onOpenThread?.(selected)
      window.requestAnimationFrame(() => {
        document.getElementById(`tf-general-message-${selected.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      })
      return
    }
    if (olderFocusLoads.current.scope !== scope) olderFocusLoads.current = { scope, attempts: 0 }
    if (more && cursor && !loadingOlder && olderFocusLoads.current.attempts < 15) {
      olderFocusLoads.current.attempts++
      void loadOlder()
    }
  }, [messageFocusId, organizationId, projectId, page, messages, more, cursor, loadingOlder, urlParams, onOpenThread, loadOlder])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = draft.trim()
    if ((!content && !attachments.files.length) || attachments.busy || sending.current || createState.loading || content.length > 5000) return
    sending.current = true
    setErrorNotice(null)
    try {
      const attachmentIds = attachments.files.length ? await attachments.prepare() : []
      await createMessage({ variables: { input: { organizationId, projectId, content, mentionedUserIds, ...(attachmentIds.length ? { attachmentIds } : {}) } } })
      attachments.clear()
      setDraft('')
      resetMentions()
      await refetch()
    } catch {
      setErrorNotice('Could not post this message. Check your project access or try again.')
    } finally {
      sending.current = false
    }
  }

  async function setPin(message: GeneralMessage, pinned: boolean) {
    if (!canModerate || pinState.loading || message.deletedAt) return
    setErrorNotice(null)
    try {
      await setPinMutation({ variables: { organizationId, projectId, messageId: message.id, pinned } })
      await Promise.all([refetch(), refetchPins()])
    } catch {
      setErrorNotice('Could not change the pin. Check project permissions or retry.')
    }
  }

  async function remove(messageId: string) {
    if (deleteState.loading) return
    setErrorNotice(null)
    try {
      await deleteMessage({ variables: { organizationId, projectId, messageId } })
      setConfirmDeleteId(null)
      setOldMessages(items => items.map(item => item.id === messageId
        ? { ...item, content: '[Message removed]', deletedAt: new Date().toISOString(), pinnedAt: null } : item))
      await Promise.all([refetch(), refetchPins()])
    } catch {
      setErrorNotice('Could not remove this message. Please retry.')
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionKeyDown(event)) return
    if (event.nativeEvent.isComposing || event.key === 'Process') return
    if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return }
    if (isCommentSendKey({
      key: event.key, shiftKey: event.shiftKey, altKey: event.altKey,
      repeat: event.repeat, isComposing: event.nativeEvent.isComposing,
    })) {
      event.preventDefault()
      if ((draft.trim() || attachments.files.length) && !attachments.busy && !sending.current && !createState.loading) event.currentTarget.form?.requestSubmit()
    }
  }

  return <div className="tf-general" aria-label="Project general discussion">
    <header className="tf-general-header">
      <div className="tf-general-icon" aria-hidden="true">#</div>
      <div>
        <p className="tf-general-eyebrow">PROJECT CHANNEL</p>
        <h2># General</h2>
        <p>Team-wide discussion for {projectName}. Not tied to any task.</p>
      </div>
      <button type="button" className="tf-general-pin-toggle" aria-expanded={showPins}
        onClick={() => setShowPins(value => !value)}>
        <span aria-hidden="true">📌</span> Pinned <span className="tf-general-pin-count">{pins.length}</span>
      </button>
    </header>
    {showPins && <section className="tf-general-pinboard" aria-label="Pinned project messages">
      <h3>Pinned messages</h3>
      {pins.length === 0 ? <p>No pinned messages yet.</p> : pins.map(message =>
        <div key={message.id} className="tf-general-pin-item">
          <strong>{message.author.name}</strong>
          <span>{message.content}</span>
          {messages.some(item => item.id === message.id) && <button type="button" onClick={() =>
            document.getElementById(`tf-general-message-${message.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
          }>View in conversation</button>}
          {canModerate && <button type="button" disabled={pinState.loading}
            onClick={() => void setPin(message, false)}>Unpin</button>}
        </div>)}
    </section>}
    <div className="tf-general-history" aria-label="General channel messages" aria-live="off">
      {more && <button className="tf-general-load" type="button" disabled={loadingOlder} onClick={() => void loadOlder()}>
        {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
      </button>}
      {loading && !page && <p className="tf-general-empty" role="status">Loading discussion…</p>}
      {error && <p className="tf-general-error" role="alert">Could not load this channel. Verify your project access.</p>}
      {!loading && !error && messages.length === 0 && <div className="tf-general-empty">
        <strong>Start the conversation</strong>
        <p>Share a project update, a question, or a decision with your team.</p>
      </div>}
      {messages.map((message, index) => <article key={message.id} className={`tf-general-message${shouldGroupAdjacentMessages(messages[index - 1], message) ? ' tf-chat-compact-followup' : ''}`} id={`tf-general-message-${message.id}`}>
        <Avatar userId={message.author.id} name={message.author.name} className="tf-general-avatar" />
        <div className="tf-general-message-body">
          <div className="tf-general-message-meta">
            <strong>{message.author.name}</strong>
            {!message.deletedAt && message.authorId === userId && <span className="tf-message-own-label" aria-label="Your message">You</span>}
            <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
            {!!message.pinnedAt && !message.deletedAt && <span className="tf-general-pinned-badge">📌 Pinned</span>}
          </div>
          <p className={message.deletedAt ? 'tf-general-removed' : 'tf-general-text'}><GeneralMentionText content={message.content} mentionedUserIds={message.mentionedUserIds} candidates={mentionCandidates} /></p>
          {!message.deletedAt && <AttachmentList scope={attachmentScope} items={messageFiles.rows.filter(item => item.parentId === message.id)} />}
          {(!message.deletedAt || message.replyCount > 0) && <div className="tf-general-actions">
            {(!message.deletedAt || message.replyCount > 0) && <button className="tf-general-reply-open" type="button"
              aria-expanded={(onOpenThread ? activeThreadId : openThreadId) === message.id}
              aria-controls={(onOpenThread ? activeThreadId : openThreadId) === message.id
                ? (onOpenThread ? 'tf-project-hub-panel' : `tf-general-thread-${message.id}`) : undefined}
              onClick={() => onOpenThread ? onOpenThread(message)
                : setOpenThreadId(current => current === message.id ? null : message.id)}>
              {(onOpenThread ? activeThreadId : openThreadId) === message.id && !onOpenThread ? 'Hide replies' : `Reply${message.replyCount ? ` · ${message.replyCount} ${message.replyCount === 1 ? 'reply' : 'replies'}` : ''}`}
            </button>}
            {!message.deletedAt && <>
            {canModerate && <button className="tf-general-pin-action" type="button" disabled={pinState.loading}
              onClick={() => void setPin(message, !message.pinnedAt)}>
              {message.pinnedAt ? 'Unpin' : 'Pin'}
            </button>}
            {(message.authorId === userId || canModerate) && (
            confirmDeleteId === message.id ? <div className="tf-general-confirm" role="group" aria-label="Remove message confirmation">
              <span>Delete this message?</span>
              <button type="button" disabled={deleteState.loading} onClick={() => void remove(message.id)}>Delete</button>
              <button type="button" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
            </div> : <button className="tf-general-remove" type="button" onClick={() => setConfirmDeleteId(message.id)}>Delete</button>
            )}
            </>}
          </div>}
          {!onOpenThread && openThreadId === message.id && <GeneralReplyThread
            key={`${organizationId}:${projectId}:${message.id}`}
            organizationId={organizationId} projectId={projectId} parent={message}
            userId={userId} canModerate={canModerate}
            onChanged={() => void refetch()}
          />}
        </div>
      </article>)}
    </div>
    <div className="tf-general-composer-wrap">
      {messageFiles.failed && <p className="tf-general-error" role="status">Attachments could not be loaded.</p>}
      {errorNotice && <p className="tf-general-error" role="alert">{errorNotice}</p>}
      <form className="tf-general-composer" onSubmit={event => void submit(event)}>
        <label htmlFor="tf-general-compose">Message # General</label>
        <textarea id="tf-general-compose" ref={mentionInputRef} disabled={attachments.busy || createState.loading} value={draft} maxLength={5000}
          onChange={event => changeMentionDraft(event.target.value, event.target.selectionStart)} onKeyDown={handleKeyDown}
          placeholder="Share an update with the project…" rows={1} />
        <GeneralMentionPicker options={mentionOptions} active={activeMention}
          loading={mentionsLoading} onPick={pickMention} />
        <AttachmentComposer draft={attachments} disabled={createState.loading} />
        <div className="tf-general-toolbar">
          <span>Enter to send · Shift+Enter for a new line</span>
          <button type="submit" disabled={(!draft.trim() && !attachments.files.length) || attachments.busy || createState.loading}>
            {createState.loading ? 'Sending…' : 'Send message ↗'}
          </button>
        </div>
      </form>
    </div>
  </div>
}
