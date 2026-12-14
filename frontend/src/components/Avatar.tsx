import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  getAvatarSnapshot,
  subscribeAvatar,
} from '../lib/avatar-store'
import { getSessionVersion } from '../lib/auth-tokens'
import './Avatar.css'

type Props = {
  userId: string
  name: string
  className?: string
  enabled?: boolean
  lazy?: boolean
  scope?: string
}

export function Avatar({
  userId,
  name,
  className = '',
  enabled = true,
  lazy = false,
  scope = '',
}: Props) {
  const version = getSessionVersion()
  const element = useRef<HTMLSpanElement>(null)

  const visibilityKey = JSON.stringify([
    version, userId, scope,
  ])

  const [visibleKey, setVisibleKey] =
    useState<string | null>(null)

  useEffect(() => {
    if (
      !enabled ||
      !lazy ||
      !element.current ||
      typeof IntersectionObserver === 'undefined'
    ) return

    let active = true
    const observer = new IntersectionObserver(entries => {
      if (!active) return
      const entry = entries[0]

      setVisibleKey(current =>
        entry?.isIntersecting
          ? visibilityKey
          : current === visibilityKey ? null : current,
      )
    })

    observer.observe(element.current)

    return () => { active = false; observer.disconnect() }
  }, [enabled, lazy, visibilityKey])

  const shouldLoad = enabled && (
    !lazy ||
    typeof IntersectionObserver === 'undefined' ||
    visibleKey === visibilityKey
  )

  const subscribe = useCallback(
    (listener: () => void) =>
      shouldLoad
        ? subscribeAvatar(userId, version, listener, scope)
        : () => {},
    [userId, version, scope, shouldLoad],
  )

  const snapshot = useCallback(
    () => shouldLoad
      ? getAvatarSnapshot(userId, version, scope)
      : null,
    [userId, version, scope, shouldLoad],
  )

  const url = useSyncExternalStore(subscribe, snapshot)

  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  const initials = name.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => Array.from(part)[0] ?? '')
    .join('')
    .toUpperCase()

  return (
    <span
      ref={element}
      className={`tf-avatar ${className}`}
      aria-hidden="true"
    >
      {url && failedUrl !== url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          onError={() => setFailedUrl(url)}
        />
      ) : initials || '?'}
    </span>
  )
}
