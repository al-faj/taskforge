import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from './Logo'
import {
  claimAutomaticRefreshRetry,
  getRefreshCooldownSeconds,
} from '../lib/refresh-cooldown'

type Props = {
  retry: () => void
  from: string
}

export function SessionRecoveryPanel({ retry, from }: Props) {
  const [seconds, setSeconds] = useState(getRefreshCooldownSeconds)

  useEffect(() => {
    if (seconds === 0) return

    const timer = window.setInterval(() => {
      const remaining = getRefreshCooldownSeconds()
      setSeconds(remaining)

      if (remaining === 0 && claimAutomaticRefreshRetry()) {
        retry()
      }
    }, 1000)

    return () => window.clearInterval(timer)
  }, [seconds, retry])

  const coolingDown = seconds > 0

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--app-bg)] px-5 text-[var(--app-text)]">
      <section className="w-full max-w-md rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-8 text-center">
        <Logo className="mx-auto mb-5 size-16" />

        <h1 className="text-xl font-semibold">
          {coolingDown
            ? 'Too many requests'
            : 'Unable to restore your session'}
        </h1>

        <p role="status" className="mt-3 text-sm leading-7 text-[var(--app-muted)]">
          {coolingDown
            ? 'The temporary request limit has been reached. Your saved session has not been cleared. Please wait before trying again.'
            : 'The service may be temporarily unavailable. Your saved session has not been cleared. Check your connection and try again.'}
        </p>

        <button
          type="button"
          disabled={coolingDown}
          onClick={() => {
            if (getRefreshCooldownSeconds() === 0) retry()
          }}
          className="mt-6 w-full cursor-pointer rounded-xl bg-[var(--app-accent)] px-5 py-3 text-sm font-medium text-[var(--app-on-accent)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:brightness-100"
        >
          {coolingDown
            ? `Retry in ${seconds} seconds`
            : 'Retry connection'}
        </button>

        <Link
          to="/login"
          state={{ from }}
          className="mt-4 inline-block text-sm text-[var(--app-accent-text)]"
        >
          Sign in again
        </Link>
      </section>
    </main>
  )
}
