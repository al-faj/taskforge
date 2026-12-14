import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getSessionVersion } from '../../lib/auth-tokens'
import { onSessionChanged } from '../../lib/session-change'
import { assertAttachmentSession, attachmentsEnabled, listDiscussionFiles, MAX_FILES, uploadDiscussionFile, validateDiscussionFile } from './discussion-attachment-api'
import type { AttachedFile, Scope, StagedFile } from './discussion-attachment-api'

type Draft = { key: string; file: File; staged?: StagedFile }
function subscribe(listener: () => void) { return onSessionChanged(listener) }
export function useAttachmentSession() { return useSyncExternalStore(subscribe, getSessionVersion) }
export function useDiscussionAttachments(scope: Scope, owner = '') {
  const version = useAttachmentSession()
  const scopeKey = `${version}:${scope.organizationId}:${scope.projectId}:${scope.kind}:${scope.taskId ?? ''}:${owner}`
  const [draft, setDraft] = useState<{ key: string; files: Draft[] }>({ key: scopeKey, files: [] })
  const [status, setStatus] = useState<{ key: string; busy: boolean; notice: string }>({ key: scopeKey, busy: false, notice: '' })
  const active = useRef<AbortController | null>(null)
  const files = draft.key === scopeKey ? draft.files : []
  const busy = status.key === scopeKey && status.busy
  const notice = status.key === scopeKey ? status.notice : ''
  useEffect(() => () => { active.current?.abort() }, [scopeKey])
  function add(input: FileList | File[]) {
    if (!attachmentsEnabled || busy || active.current) return
    const selected = Array.from(input)
    const invalid = selected.map(validateDiscussionFile).find(Boolean)
    if (invalid || files.length + selected.length > MAX_FILES) {
      setStatus({ key: scopeKey, busy: false, notice: invalid || 'Maximum five files per message.' }); return
    }
    setDraft({ key: scopeKey, files: [...files, ...selected.map(file => ({ key: crypto.randomUUID(), file }))] })
    setStatus({ key: scopeKey, busy: false, notice: '' })
  }
  function remove(key: string) {
    if (active.current || busy) return
    setDraft({ key: scopeKey, files: files.filter(file => file.key !== key) })
  }
  function clear() { setDraft({ key: scopeKey, files: [] }); setStatus({ key: scopeKey, busy: false, notice: '' }) }
  async function prepare(): Promise<string[]> {
    if (!attachmentsEnabled || !files.length) return []
    if (active.current) throw new Error('An upload is already running.')
    const controller = new AbortController()
    active.current = controller
    const next = [...files]
    setStatus({ key: scopeKey, busy: true, notice: 'Preparing attachments…' })
    try {
      for (let i = 0; i < next.length; i++) {
        if (controller.signal.aborted) throw new Error('Upload canceled.')
        assertAttachmentSession(version)
        const current = next[i]
        if (!current.staged || Date.parse(current.staged.expiresAt) <= Date.now() + 5000) {
          const staged = await uploadDiscussionFile(scope, current.file, version, controller.signal, percent => {
            setStatus({ key: scopeKey, busy: true, notice: percent === 100 ? `Checking file ${i + 1} of ${next.length}…` : `Uploading ${i + 1} of ${next.length} · ${percent}%` })
          })
          next[i] = { ...current, staged }
          setDraft({ key: scopeKey, files: [...next] })
        }
      }
      assertAttachmentSession(version)
      if (controller.signal.aborted) throw new Error('Upload canceled.')
      setStatus({ key: scopeKey, busy: false, notice: '' })
      return next.map(item => item.staged!.id)
    } catch (error) {
      setStatus({ key: scopeKey, busy: false, notice: error instanceof Error ? error.message : 'Upload failed.' })
      throw error
    } finally { if (active.current === controller) active.current = null }
  }
  return { files, busy, notice, add, remove, clear, prepare, cancel: () => active.current?.abort() }
}
export function useDiscussionFileList(scope: Scope, parentIds: string[]) {
  const version = useAttachmentSession()
  const ids = [...new Set(parentIds)].slice(-200).sort().join(',')
  const { organizationId, projectId, kind, taskId } = scope
  const key = `${version}:${organizationId}:${projectId}:${kind}:${taskId ?? ''}:${ids}`
  const [result, setResult] = useState<{ key: string; rows: AttachedFile[]; failed: boolean }>({ key: '', rows: [], failed: false })
  useEffect(() => {
    if (!attachmentsEnabled || !ids) return
    const controller = new AbortController()
    let running = false
    async function load() {
      if (running || controller.signal.aborted) return
      running = true
      try {
        const rows = await listDiscussionFiles({ organizationId, projectId, kind, taskId }, ids.split(','), version, controller.signal)
        if (!controller.signal.aborted) setResult({ key, rows, failed: false })
      } catch { if (!controller.signal.aborted) setResult({ key, rows: [], failed: true }) }
      finally { running = false }
    }
    void load()
    const timer = window.setInterval(() => void load(), 30_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [key, ids, organizationId, projectId, kind, taskId, version])
  return result.key === key ? result : { rows: [], failed: false }
}
