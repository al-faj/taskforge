import { readAvatar } from './avatar-api'
import { readTeamAvatar } from './team-avatar-loader'
import { getSessionVersion } from './auth-tokens'
import { onSessionChanged } from './session-change'

type Listener = () => void

type Entry = {
  userId: string
  version: number
  scope: string
  url: string | null
  controller: AbortController | null
  listeners: Set<Listener>
}

const entries = new Map<string, Entry>()

function keyFor(
  userId: string,
  version: number,
  scope = '',
) {
  return JSON.stringify([version, userId, scope])
}

function publish(entry: Entry) {
  for (const listener of [...entry.listeners]) {
    listener()
  }
}

function releaseImage(entry: Entry) {
  entry.controller?.abort()
  entry.controller = null

  if (entry.url) {
    URL.revokeObjectURL(entry.url)
    entry.url = null
  }
}

function load(entry: Entry) {
  const key = keyFor(entry.userId, entry.version, entry.scope)

  releaseImage(entry)
  publish(entry)

  if (
    entry.version !== getSessionVersion() ||
    entries.get(key) !== entry ||
    entry.listeners.size === 0
  ) return

  const controller = new AbortController()

  entry.controller = controller

  const request = entry.scope
    ? readTeamAvatar(entry.userId, controller.signal)
    : readAvatar(entry.userId, controller.signal)

  void request
    .then(blob => {
      if (
        controller.signal.aborted ||
        entry.controller !== controller ||
        entries.get(key) !== entry ||
        entry.version !== getSessionVersion() ||
        entry.listeners.size === 0
      ) return

      if (blob) {
        entry.url = URL.createObjectURL(blob)
      }

      publish(entry)
    })
    .catch(() => {
      // Private image failures retain the initials fallback.
    })
    .finally(() => {
      if (entry.controller === controller) {
        entry.controller = null
      }
    })
}

export function getAvatarSnapshot(
  userId: string,
  version: number,
  scope = '',
): string | null {
  if (version !== getSessionVersion()) return null

  return entries.get(keyFor(userId, version, scope))?.url ?? null
}

export function subscribeAvatar(
  userId: string,
  version: number,
  listener: Listener,
  scope = '',
) {
  if (!userId || version !== getSessionVersion()) {
    return () => {}
  }

  const key = keyFor(userId, version, scope)
  let entry = entries.get(key)

  if (!entry) {
    entry = {
      userId,
      version,
      scope,
      url: null,
      controller: null,
      listeners: new Set([listener]),
    }

    entries.set(key, entry)
    load(entry)
  } else {
    entry.listeners.add(listener)
  }

  const subscribed = entry

  return () => {
    subscribed.listeners.delete(listener)

    // Allow components to remount within the same React commit
    // without repeating an identical image request.
    queueMicrotask(() => {
      if (
        subscribed.listeners.size === 0 &&
        entries.get(key) === subscribed
      ) {
        entries.delete(key)
        releaseImage(subscribed)
      }
    })
  }
}

export function invalidateAvatar(
  userId: string,
  version: number,
) {
  if (version !== getSessionVersion()) return

  const entry = entries.get(keyFor(userId, version))

  if (entry) load(entry)
}

export function clearAvatarStore() {
  const previous = [...entries.values()]

  entries.clear()

  for (const entry of previous) {
    releaseImage(entry)
    publish(entry)
  }
}

// Immediately abort private image requests and release object URLs
// whenever the authenticated session changes.
onSessionChanged(clearAvatarStore)
