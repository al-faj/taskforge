// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import {
  claimAutomaticRefreshRetry,
  clearRefreshCooldown,
  getRefreshCooldownSeconds,
  markRefreshRateLimited,
} from './refresh-cooldown'
import { clearTokens, getRefreshToken, setTokens } from './auth-tokens'
import { refreshSession } from './session-refresh'
import { SessionRecoveryPanel } from '../components/SessionRecoveryPanel'

beforeEach(() => {
  clearTokens()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'))
})

afterEach(() => {
  cleanup()
  clearTokens()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('refresh rate-limit recovery', () => {
  it('persists a bounded cooldown in session storage', () => {
    markRefreshRateLimited()

    expect(getRefreshCooldownSeconds()).toBe(60)

    const raw = sessionStorage.getItem('workbench_refresh_cooldown')
    expect(raw).not.toBeNull()

    expect(JSON.parse(raw!)).toEqual({
      until: Date.now() + 60_000,
      automaticRetryUsed: false,
    })

    vi.advanceTimersByTime(15_000)

    expect(getRefreshCooldownSeconds()).toBe(45)
  })

  it('blocks automatic recovery before cooldown expires', () => {
    markRefreshRateLimited()

    expect(claimAutomaticRefreshRetry()).toBe(false)
  })

  it('allows only one automatic recovery during a recovery episode', () => {
    markRefreshRateLimited()
    vi.advanceTimersByTime(60_000)

    expect(claimAutomaticRefreshRetry()).toBe(true)
    expect(claimAutomaticRefreshRetry()).toBe(false)

    markRefreshRateLimited()
    vi.advanceTimersByTime(60_000)

    expect(claimAutomaticRefreshRetry()).toBe(false)
  })

  it('clears cooldown when a new session starts or ends', () => {
    markRefreshRateLimited()
    setTokens('access', 'refresh')

    expect(getRefreshCooldownSeconds()).toBe(0)

    markRefreshRateLimited()
    clearTokens()

    expect(getRefreshCooldownSeconds()).toBe(0)
    expect(getRefreshToken()).toBeNull()
  })

  it('blocks refresh requests during an HTTP 429 cooldown', async () => {
    setTokens('access', 'refresh')

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 429 }),
    )

    vi.stubGlobal('fetch', fetchMock)

    expect(await refreshSession()).toBe('unavailable')
    expect(getRefreshCooldownSeconds()).toBe(60)
    expect(await refreshSession()).toBe('unavailable')

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(getRefreshToken()).toBe('refresh')
  })

  it('handles GraphQL throttling returned with HTTP 200', async () => {
    setTokens('access', 'refresh')

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        errors: [{ extensions: { code: 'TOO_MANY_REQUESTS' } }],
      }), { status: 200 }),
    )

    vi.stubGlobal('fetch', fetchMock)

    expect(await refreshSession()).toBe('unavailable')
    expect(getRefreshCooldownSeconds()).toBe(60)
    expect(await refreshSession()).toBe('unavailable')

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(getRefreshToken()).toBe('refresh')
  })

  it('does not associate a stale throttled response with a new session', async () => {
    setTokens('old-access', 'old-refresh')

    let resolveResponse!: (response: Response) => void

    vi.stubGlobal('fetch', vi.fn().mockReturnValue(
      new Promise<Response>(resolve => {
        resolveResponse = resolve
      }),
    ))

    const pending = refreshSession()

    setTokens('new-access', 'new-refresh')
    resolveResponse(new Response(null, { status: 429 }))

    expect(await pending).toBe('stale')
    expect(getRefreshCooldownSeconds()).toBe(0)
    expect(getRefreshToken()).toBe('new-refresh')
  })

  it('does not create a rate-limit cooldown for a server outage', async () => {
    setTokens('access', 'refresh')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(null, { status: 503 }),
    ))

    expect(await refreshSession()).toBe('unavailable')
    expect(getRefreshCooldownSeconds()).toBe(0)
    expect(getRefreshToken()).toBe('refresh')
  })

  it('shows a countdown and performs one controlled automatic retry', () => {
    markRefreshRateLimited()
    const retry = vi.fn()

    const view = render(
      <MemoryRouter>
        <SessionRecoveryPanel retry={retry} from="/dashboard" />
      </MemoryRouter>,
    )

    const button = screen.getByRole('button', {
      name: 'Retry in 60 seconds',
    }) as HTMLButtonElement

    expect(button.disabled).toBe(true)

    fireEvent.click(button)
    expect(retry).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(59_000)
    })

    expect(screen.getByRole('button', {
      name: 'Retry in 1 seconds',
    })).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(retry).toHaveBeenCalledOnce()

    view.unmount()
    markRefreshRateLimited()

    render(
      <MemoryRouter>
        <SessionRecoveryPanel retry={retry} from="/dashboard" />
      </MemoryRouter>,
    )

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(retry).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', {
      name: 'Retry connection',
    }))

    expect(retry).toHaveBeenCalledTimes(2)
  })

  it('keeps manual retry available without a rate-limit cooldown', () => {
    clearRefreshCooldown()
    const retry = vi.fn()

    render(
      <MemoryRouter>
        <SessionRecoveryPanel retry={retry} from="/dashboard" />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', {
      name: 'Retry connection',
    }))

    expect(retry).toHaveBeenCalledOnce()
  })
})
