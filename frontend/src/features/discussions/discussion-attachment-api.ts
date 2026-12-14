import { getAccessToken, getSessionVersion } from '../../lib/auth-tokens'

export const attachmentsEnabled = import.meta.env.VITE_DISCUSSION_ATTACHMENTS_ENABLED === 'true'
export const MAX_FILES = 5
export const MAX_BYTES = 10 * 1024 * 1024
export const ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.txt'
export type Scope = { organizationId: string; projectId: string; kind: 'GENERAL' | 'TASK' | 'ANNOUNCEMENT'; taskId?: string }
export type FileMetadata = { id: string; fileName: string; contentType: string; sizeBytes: number }
export type AttachedFile = FileMetadata & { parentId: string; slot: number }
export type StagedFile = FileMetadata & { expiresAt: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', txt: 'text/plain' }
function validName(name: string, type: string, size: number) {
  return name === name.trim() && !name.startsWith('.') && !/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}]/u.test(name) && new TextEncoder().encode(name).length <= 240 && Object.hasOwn(TYPES, name.split('.').at(-1)?.toLowerCase() ?? '') && name.lastIndexOf('.') > 0 && TYPES[name.split('.').at(-1)!.toLowerCase()] === type && Number.isSafeInteger(size) && size > 0 && size <= MAX_BYTES
}
export function validateDiscussionFile(file: File) {
  return validName(file.name, file.type, file.size) ? null : 'Choose a JPG, PNG, WebP, PDF or TXT file up to 10 MB with a valid filename.'
}
export function assertAttachmentSession(version: number) {
  if (version !== getSessionVersion() || !getAccessToken()) throw new Error('Your session has changed. Sign in again.')
}
function endpoint(scope: Scope) {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.projectId)) throw new Error('Invalid project.')
  const url = new URL(import.meta.env.VITE_GRAPHQL_URL || 'http://localhost:3000/graphql', window.location.origin)
  url.pathname = url.pathname.replace(/\/graphql\/?$/, '') + '/discussion-attachments/' + scope.organizationId + '/' + scope.projectId
  url.search = ''; url.hash = ''
  return url.toString()
}
function errorFor(status: number) {
  if (status === 401) return 'Your session expired. Sign in again.'
  if (status === 429) return 'Attachment limit reached. Try again later.'
  if (status === 413) return 'File exceeds 10 MB.'
  if (status === 400 || status === 415) return 'File rejected. Check the file type and contents.'
  return 'Attachment service unavailable or access denied.'
}
function isMetadata(value: unknown): value is FileMetadata {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<FileMetadata>
  return typeof v.id === 'string' && UUID.test(v.id) && typeof v.fileName === 'string' && typeof v.contentType === 'string' && typeof v.sizeBytes === 'number' && validName(v.fileName, v.contentType, v.sizeBytes)
}
export function parseAttachmentList(value: unknown, ids: string[]): AttachedFile[] {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items) || value.items.length > 250) throw new Error('Invalid attachment response.')
  const seen = new Set<string>()
  return value.items.map((item: unknown) => {
    if (!isMetadata(item)) throw new Error('Invalid attachment response.')
    const row = item as AttachedFile
    if (!ids.includes(row.parentId) || !Number.isInteger(row.slot) || row.slot < 1 || row.slot > 5 || seen.has(row.id)) throw new Error('Invalid attachment response.')
    seen.add(row.id)
    return { id: row.id, fileName: row.fileName, contentType: row.contentType, sizeBytes: row.sizeBytes, parentId: row.parentId, slot: row.slot }
  })
}
export async function uploadDiscussionFile(scope: Scope, file: File, version: number, signal: AbortSignal, progress: (percent: number) => void): Promise<StagedFile> {
  const invalid = validateDiscussionFile(file)
  if (invalid) throw new Error(invalid)
  assertAttachmentSession(version)
  const bytes = new TextEncoder().encode(JSON.stringify({ fileName: file.name.normalize('NFC'), contentType: file.type, kind: scope.kind, ...(scope.taskId ? { taskId: scope.taskId } : {}) }))
  const header = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  // XHR is used only for the binary upload so real transfer progress is available.
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('Upload canceled.')); return }
    const xhr = new XMLHttpRequest()
    const cancel = () => xhr.abort()
    const fail = (message: string) => reject(new Error(message))
    xhr.open('POST', endpoint(scope)); xhr.timeout = 90_000
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('Authorization', 'Bearer ' + getAccessToken())
    xhr.setRequestHeader('x-attachment-metadata', header)
    xhr.upload.onprogress = event => { if (event.lengthComputable) progress(Math.round(100 * event.loaded / event.total)) }
    xhr.onerror = () => fail('Upload failed. Try again later.')
    xhr.ontimeout = () => fail('Upload timed out. Try again later.')
    xhr.onabort = () => fail('Upload canceled.')
    xhr.onloadend = () => signal.removeEventListener('abort', cancel)
    xhr.onload = () => {
      try {
        assertAttachmentSession(version)
        if (xhr.status !== 201) throw new Error(errorFor(xhr.status))
        const result: unknown = JSON.parse(xhr.responseText)
        if (!isMetadata(result)) throw new Error('Upload could not be confirmed.')
        const staged = result as StagedFile
        if (staged.fileName !== file.name.normalize('NFC') || staged.contentType !== file.type || staged.sizeBytes !== file.size || typeof staged.expiresAt !== 'string' || !(Date.parse(staged.expiresAt) > Date.now())) throw new Error('Upload could not be confirmed.')
        resolve({ id: staged.id, fileName: staged.fileName, contentType: staged.contentType, sizeBytes: staged.sizeBytes, expiresAt: staged.expiresAt })
      } catch { fail(xhr.status === 201 ? 'Upload could not be confirmed.' : errorFor(xhr.status)) }
    }
    signal.addEventListener('abort', cancel, { once: true })
    xhr.send(file)
  })
}
async function get(scope: Scope, suffix: string, version: number, signal: AbortSignal) {
  assertAttachmentSession(version)
  const response = await fetch(endpoint(scope) + suffix, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error', headers: { Authorization: 'Bearer ' + getAccessToken() } })
  assertAttachmentSession(version)
  if (!response.ok) throw new Error(errorFor(response.status))
  return response
}
export async function listDiscussionFiles(scope: Scope, ids: string[], version: number, signal: AbortSignal) {
  const rows: AttachedFile[] = []
  for (let offset = 0; offset < ids.length; offset += 50) {
    const chunk = ids.slice(offset, offset + 50)
    if (chunk.some(id => !UUID.test(id))) throw new Error('Invalid message identifier.')
    const res = await get(scope, '/metadata?' + new URLSearchParams({ kind: scope.kind, parentIds: chunk.join(',') }), version, signal)
    rows.push(...parseAttachmentList(await res.json(), chunk))
    assertAttachmentSession(version)
  }
  return rows
}
export async function readDiscussionFile(scope: Scope, item: FileMetadata, version: number, signal: AbortSignal) {
  if (!isMetadata(item)) throw new Error('Invalid attachment.')
  const res = await get(scope, '/' + item.id, version, signal)
  if (res.headers.get('content-type') !== 'application/octet-stream' || Number(res.headers.get('content-length')) !== item.sizeBytes) throw new Error('Invalid download response.')
  const blob = await res.blob()
  assertAttachmentSession(version)
  if (blob.size !== item.sizeBytes) throw new Error('Invalid download response.')
  return blob
}
