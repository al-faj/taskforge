import { useEffect, useId, useRef, useState } from 'react'
import { attachmentsEnabled, ACCEPT, readDiscussionFile, assertAttachmentSession } from './discussion-attachment-api'
import type { Scope, AttachedFile } from './discussion-attachment-api'
import { useAttachmentSession, type useDiscussionAttachments } from './use-discussion-attachments'
import './DiscussionAttachments.css'

function Paperclip() { return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2" transform="translate(2 1) scale(.85)" /></svg> }
function sizeLabel(bytes: number) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB` }
export function AttachmentComposer({ draft, disabled }: { draft: ReturnType<typeof useDiscussionAttachments>; disabled: boolean }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  if (!attachmentsEnabled) return null
  return <div className="tf-attachments-compose" onDragOver={event => { if (!disabled && !draft.busy && event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={event => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); if (!disabled && !draft.busy) draft.add(event.dataTransfer.files) }}>
    <div className="tf-attachments-tools">
      <input ref={input} id={id} type="file" hidden accept={ACCEPT} multiple disabled={disabled || draft.busy} onChange={event => { if (event.currentTarget.files) draft.add(event.currentTarget.files); event.currentTarget.value = '' }} />
      <button className="tf-attachment-button" type="button" aria-label="Attach files" title="Attach files" disabled={disabled || draft.busy || draft.files.length >= 5} onClick={() => input.current?.click()}><Paperclip /></button>
      <span>Attach or drop files · 10 MB each · {draft.files.length}/5</span>
      {draft.busy && <button className="tf-attachment-button" type="button" onClick={draft.cancel}>Cancel upload</button>}
    </div>
    {draft.files.map(item => <div className="tf-attachment-card" key={item.key}><Paperclip /><span className="tf-attachment-name">{item.file.name}<small>{sizeLabel(item.file.size)}{item.staged ? ' · Ready' : ''}</small></span><button className="tf-attachment-button" type="button" aria-label={`Remove ${item.file.name}`} disabled={disabled || draft.busy} onClick={() => draft.remove(item.key)}>×</button></div>)}
    {draft.notice && <span className="tf-attachment-notice" role="status">{draft.notice}</span>}
  </div>
}
function AttachmentCard({ scope, item }: { scope: Scope; item: AttachedFile }) {
  const version = useAttachmentSession()
  const key = `${version}:${scope.organizationId}:${scope.projectId}:${item.id}`
  const [state, setState] = useState<{ key: string; url?: string; busy?: boolean; error?: string }>({ key: '' })
  const active = useRef<AbortController | null>(null)
  const preview = useRef<string | null>(null)
  const current: typeof state = state.key === key ? state : { key }
  useEffect(() => () => { active.current?.abort(); if (preview.current) { URL.revokeObjectURL(preview.current); preview.current = null } }, [key])
  async function open(asPreview: boolean) {
    if (active.current) return
    const controller = new AbortController(); active.current = controller
    setState({ key, busy: true })
    if (preview.current) { URL.revokeObjectURL(preview.current); preview.current = null }
    try {
      const bytes = await readDiscussionFile(scope, item, version, controller.signal)
      assertAttachmentSession(version)
      if (controller.signal.aborted) return
      if (asPreview && ['image/jpeg', 'image/png', 'image/webp'].includes(item.contentType)) {
        const url = URL.createObjectURL(new Blob([bytes], { type: item.contentType }))
        preview.current = url; setState({ key, url })
      } else {
        const url = URL.createObjectURL(bytes)
        const link = document.createElement('a'); link.href = url; link.download = item.fileName; link.rel = 'noopener'; link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        setState({ key })
      }
    } catch { if (!controller.signal.aborted) setState({ key, error: 'Unable to access this attachment.' }) }
    finally { if (active.current === controller) active.current = null }
  }
  return <div className="tf-attachment-card-wrap"><div className="tf-attachment-card"><Paperclip /><span className="tf-attachment-name">{item.fileName}<small>{sizeLabel(item.sizeBytes)}</small></span>
    {item.contentType.startsWith('image/') && <button type="button" className="tf-attachment-button" disabled={current.busy} onClick={() => void open(true)}>Preview</button>}
    <button type="button" className="tf-attachment-button" disabled={current.busy} onClick={() => void open(false)}>Download</button></div>
    {current.url && <img className="tf-attachment-preview" src={current.url} alt={item.fileName} />}
    {current.error && <small role="alert">{current.error}</small>}
  </div>
}
export function AttachmentList({ scope, items }: { scope: Scope; items: AttachedFile[] }) {
  if (!attachmentsEnabled || !items.length) return null
  return <div className="tf-attachment-list">{items.map(item => <AttachmentCard key={item.id} scope={scope} item={item} />)}</div>
}
