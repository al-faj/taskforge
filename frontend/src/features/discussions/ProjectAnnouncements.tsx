import { useMutation, useQuery } from '@apollo/client/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import {
  ANNOUNCEMENTS,
  ANNOUNCEMENT_BY_ID,
  CREATE_ANNOUNCEMENT,
  DELETE_ANNOUNCEMENT,
  SET_ANNOUNCEMENT_PIN,
  UPDATE_ANNOUNCEMENT,
} from './project-announcements.graphql'
import './ProjectAnnouncements.css'
import { AttachmentComposer, AttachmentList } from './DiscussionAttachments'
import { useAttachmentSession, useDiscussionAttachments, useDiscussionFileList } from './use-discussion-attachments'
import { assertAttachmentSession, type Scope } from './discussion-attachment-api'

type Priority = 'NORMAL' | 'IMPORTANT' | 'CRITICAL'
type Role = 'ADMIN' | 'MANAGER' | 'EMPLOYEE'

export type ProjectAnnouncement = {
  id: string
  organizationId: string
  projectId: string
  authorId: string
  title: string
  body: string
  priority: Priority
  pinned: boolean
  editedById: string | null
  pinnedById: string | null
  createdAt: string
  updatedAt: string
  author: { id: string; name: string }
}

type AnnouncementPage = {
  items: ProjectAnnouncement[]
  hasMore: boolean
  nextCursor: string | null
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

function mutationMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The announcement action failed.'
}

export default function ProjectAnnouncements({
  organizationId,
  projectId,
  userId,
  role,
  highlightId,
}: {
  organizationId: string
  projectId: string
  userId: string
  role?: Role
  highlightId?: string | null
}) {
  const [showCreate, setShowCreate] = useState(false)
  const [publishId, setPublishId] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const highlightRef = useRef<HTMLElement | null>(null)
  const canManage = role === 'ADMIN' || role === 'MANAGER'
  const attachmentSession = useAttachmentSession()
  const attachmentScope: Scope = { organizationId, projectId, kind: 'ANNOUNCEMENT' }
  const attachments = useDiscussionAttachments(attachmentScope, userId)
  const publishing = useRef(false)
  const [preparing, setPreparing] = useState(false)

  const { data, loading, error, fetchMore, refetch } = useQuery<{
    projectAnnouncements: AnnouncementPage
  }>(ANNOUNCEMENTS, {
    variables: { input: { organizationId, projectId, first: 20 } },
    skip: !organizationId || !projectId,
    fetchPolicy: 'cache-and-network',
  })
  const { data: highlightedData, error: highlightedError } = useQuery<{
    projectAnnouncement: ProjectAnnouncement
  }>(ANNOUNCEMENT_BY_ID, {
    variables: { organizationId, projectId, announcementId: highlightId ?? '' },
    skip: !organizationId || !projectId || !highlightId,
    fetchPolicy: 'cache-and-network',
  })
  const [createAnnouncement, createState] = useMutation(CREATE_ANNOUNCEMENT)
  const [updateAnnouncement, updateState] = useMutation(UPDATE_ANNOUNCEMENT)
  const [setPin, pinState] = useMutation(SET_ANNOUNCEMENT_PIN)
  const [deleteAnnouncement, deleteState] = useMutation(DELETE_ANNOUNCEMENT)
  const page = data?.projectAnnouncements
  const announcements = useMemo(() => {
    const items = page?.items ?? []
    const highlighted = highlightedData?.projectAnnouncement
    return highlighted && !items.some(item => item.id === highlighted.id) ? [highlighted, ...items] : items
  }, [page?.items, highlightedData?.projectAnnouncement])
  const announcementFiles = useDiscussionFileList(attachmentScope, announcements.map(item => item.id))
  const createBusy = preparing || createState.loading
  const busy = createBusy || updateState.loading || pinState.loading || deleteState.loading

  useEffect(() => {
    if (!highlightId || !highlightRef.current) return
    highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    highlightRef.current.focus({ preventScroll: true })
  }, [highlightId, announcements])

  function openCreate() {
    attachments.clear()
    setPublishId(crypto.randomUUID())
    setActionError('')
    setShowCreate(true)
  }

  function closeCreate() {
    if (publishing.current || createState.loading) return
    attachments.clear()
    setShowCreate(false)
    setPublishId('')
  }

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canManage || publishing.current || createState.loading || attachments.busy) return
    const form = new FormData(event.currentTarget)
    const body = String(form.get('body') ?? '')
    if (!body.trim() && !attachments.files.length) { setActionError('Enter an announcement body or attach a file.'); return }
    publishing.current = true
    setPreparing(true)
    setActionError('')
    try {
      const attachmentIds = attachments.files.length ? await attachments.prepare() : []
      if (attachmentIds.length) assertAttachmentSession(attachmentSession)
      await createAnnouncement({ variables: { input: {
        clientMutationId: publishId,
        organizationId,
        projectId,
        title: String(form.get('title') ?? ''),
        body,
        ...(attachmentIds.length ? { attachmentIds } : {}),
        priority: String(form.get('priority') ?? 'NORMAL'),
        pinned: form.get('pinned') === 'on',
      } } })
      attachments.clear()
      setShowCreate(false)
      setPublishId('')
      try { await refetch() } catch { setActionError('Announcement published. Refresh to see it.') }
    } catch (mutationError) {
      setActionError(mutationMessage(mutationError))
    } finally {
      publishing.current = false
      setPreparing(false)
    }
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>, announcement: ProjectAnnouncement) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setActionError('')
    try {
      await updateAnnouncement({ variables: { input: {
        organizationId,
        projectId,
        announcementId: announcement.id,
        title: String(form.get('title') ?? ''),
        ...(String(form.get('body') ?? '') || announcement.body ? { body: String(form.get('body') ?? '') } : {}),
        priority: String(form.get('priority') ?? announcement.priority),
      } } })
      setEditingId(null)
      await refetch()
    } catch (mutationError) {
      setActionError(mutationMessage(mutationError))
    }
  }

  async function togglePin(announcement: ProjectAnnouncement) {
    setActionError('')
    try {
      await setPin({ variables: { input: {
        organizationId,
        projectId,
        announcementId: announcement.id,
        pinned: !announcement.pinned,
      } } })
      await refetch()
    } catch (mutationError) {
      setActionError(mutationMessage(mutationError))
    }
  }

  async function remove(announcementId: string) {
    setActionError('')
    try {
      await deleteAnnouncement({ variables: { input: { organizationId, projectId, announcementId } } })
      setConfirmDeleteId(null)
      await refetch()
    } catch (mutationError) {
      setActionError(mutationMessage(mutationError))
    }
  }

  async function loadMore() {
    if (!page?.hasMore || !page.nextCursor) return
    await fetchMore({
      variables: { input: { organizationId, projectId, first: 20, after: page.nextCursor } },
      updateQuery: (previous, { fetchMoreResult }) => {
        if (!fetchMoreResult) return previous
        const seen = new Set(previous.projectAnnouncements.items.map(item => item.id))
        return { projectAnnouncements: {
          ...fetchMoreResult.projectAnnouncements,
          items: [
            ...previous.projectAnnouncements.items,
            ...fetchMoreResult.projectAnnouncements.items.filter(item => !seen.has(item.id)),
          ],
        } }
      },
    })
  }

  function escapeCancel(event: KeyboardEvent, cancel: () => void) {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
  }

  return <section className="tf-announcements" aria-label="Project announcements">
    <header className="tf-announcements-header">
      <div>
        <span className="tf-context-eyebrow">PROJECT UPDATES</span>
        <h2>Announcements</h2>
      </div>
      {canManage && !showCreate && <button type="button" onClick={openCreate}>New announcement</button>}
    </header>

    <div className="tf-announcements-scroll">
      {canManage && showCreate && <form className="tf-announcement-form" onSubmit={submitCreate} onKeyDown={event => escapeCancel(event, closeCreate)}>
        <h3>Publish announcement</h3>
        <label>Title<input name="title" required minLength={1} maxLength={120} autoFocus disabled={createBusy} /></label>
        <label>Body<textarea name="body" required={!attachments.files.length} maxLength={3000} rows={6} disabled={createBusy} /></label>
        <AttachmentComposer draft={attachments} disabled={!canManage || createState.loading || (preparing && !attachments.busy)} />
        <div className="tf-announcement-form-row">
          <label>Priority<select name="priority" defaultValue="NORMAL" disabled={createBusy}>
            <option value="NORMAL">Normal</option><option value="IMPORTANT">Important</option><option value="CRITICAL">Critical</option>
          </select></label>
          <label className="tf-announcement-check"><input type="checkbox" name="pinned" disabled={createBusy} /> Pin</label>
        </div>
        <div className="tf-announcement-form-actions">
          <button type="button" onClick={closeCreate} disabled={createBusy}>Cancel</button>
          <button type="submit" disabled={createBusy}>{createBusy ? 'Publishing…' : 'Publish'}</button>
        </div>
      </form>}

      {actionError && <p className="tf-announcements-error" role="alert">{actionError}</p>}
      {loading && !data && <p className="tf-announcements-state" role="status">Loading announcements…</p>}
      {error && <p className="tf-announcements-state" role="alert">Announcements are unavailable for this project.</p>}
      {highlightedError && !error && <p className="tf-announcements-state" role="alert">The selected announcement is no longer available.</p>}
      {!loading && !error && announcements.length === 0 && <div className="tf-announcements-empty">
        <strong>No announcements yet</strong><p>Published project updates will appear here.</p>
      </div>}

      {announcements.map(announcement => {
        const canEdit = role === 'ADMIN' || (role === 'MANAGER' && announcement.authorId === userId)
        const highlighted = announcement.id === highlightId
        return <article
          id={`tf-announcement-${announcement.id}`}
          key={announcement.id}
          ref={highlighted ? node => { highlightRef.current = node } : undefined}
          tabIndex={highlighted ? -1 : undefined}
          className={`tf-announcement-card${highlighted ? ' is-highlighted' : ''}`}
        >
          {editingId === announcement.id ? <form className="tf-announcement-form" onSubmit={event => submitEdit(event, announcement)} onKeyDown={event => escapeCancel(event, () => setEditingId(null))}>
            <h3>Edit announcement</h3>
            <label>Title<input name="title" required maxLength={120} defaultValue={announcement.title} autoFocus disabled={updateState.loading} /></label>
            <label>Body<textarea name="body" required={Boolean(announcement.body)} maxLength={3000} rows={6} defaultValue={announcement.body} disabled={updateState.loading} /></label>
            <label>Priority<select name="priority" defaultValue={announcement.priority} disabled={updateState.loading}>
              <option value="NORMAL">Normal</option><option value="IMPORTANT">Important</option><option value="CRITICAL">Critical</option>
            </select></label>
            <div className="tf-announcement-form-actions"><button type="button" onClick={() => setEditingId(null)} disabled={updateState.loading}>Cancel</button><button type="submit" disabled={updateState.loading}>Save</button></div>
          </form> : <>
            <div className="tf-announcement-meta">
              <span className={`tf-announcement-priority is-${announcement.priority.toLowerCase()}`}>{announcement.priority.toLowerCase()}</span>
              {announcement.pinned && <span className="tf-announcement-pinned">Pinned</span>}
              <time dateTime={announcement.createdAt}>{formatDate(announcement.createdAt)}</time>
            </div>
            <h3>{announcement.title}</h3>
            <p className="tf-announcement-author">By {announcement.author.name}{announcement.updatedAt !== announcement.createdAt ? ' · edited' : ''}</p>
            <p className="tf-announcement-body">{announcement.body}</p>
            <AttachmentList scope={attachmentScope} items={announcementFiles.rows.filter(file => file.parentId === announcement.id)} />
            {canManage && <div className="tf-announcement-actions">
              {canEdit && <button type="button" onClick={() => { setEditingId(announcement.id); setConfirmDeleteId(null) }} disabled={busy}>Edit</button>}
              <button type="button" onClick={() => togglePin(announcement)} disabled={busy}>{announcement.pinned ? 'Unpin' : 'Pin'}</button>
              {canEdit && (confirmDeleteId === announcement.id
                ? <><span>Delete this announcement?</span><button type="button" className="is-danger" onClick={() => remove(announcement.id)} disabled={busy}>Confirm delete</button><button type="button" onClick={() => setConfirmDeleteId(null)} disabled={busy}>Cancel</button></>
                : <button type="button" onClick={() => setConfirmDeleteId(announcement.id)} disabled={busy}>Delete</button>)}
            </div>}
          </>}
        </article>
      })}

      {page?.hasMore && <button type="button" className="tf-announcements-more" onClick={loadMore} disabled={loading}>Load more announcements</button>}
    </div>
  </section>
}
