import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AuthProvider } from './AuthContext'
import { useAuth } from './useAuth'
import { ACCOUNT_ENTRY_HINT_KEY } from '../lib/account-entry-hint'
import { clearTokens, getRefreshToken, setTokens } from '../lib/auth-tokens'
import {
  readAttempt,
  saveAttempt,
} from '../features/github/github-oauth'

const mocks = vi.hoisted(() => ({
  clearStore: vi.fn(async () => undefined),
  logout: vi.fn<(token: string) => Promise<void>>(async () => undefined),
  login: vi.fn(async () => ({ data: { login: { accessToken: 'other-access', refreshToken: 'other-refresh', user: { id: 'u2', name: 'Other', email: 'other@example.test' } } } })),
}))

vi.mock('../lib/apollo', () => ({ apolloClient: { clearStore: mocks.clearStore } }))
vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>()
  return {
    ...actual,
    useMutation: (document: { definitions: { name?: { value: string } }[] }) => {
      const name = document.definitions.find(item => item.name)?.name?.value
      return [name === 'Logout'
        ? ({ variables }: { variables: { input: { refreshToken: string } } }) => mocks.logout(variables.input.refreshToken)
        : name === 'Login' ? mocks.login
        : vi.fn()]
    },
  }
})

function LogoutButton() {
  const { logout, login } = useAuth()
  return <><button onClick={() => { void logout().catch(() => undefined) }}>Log out</button><button onClick={() => { void login('other@example.test', 'password') }}>Log in</button></>
}

const payload = (refreshToken: string) => ({
  status: 200,
  json: async () => ({ data: { refresh: { accessToken: 'new-access', refreshToken, user: { id: 'u1', name: 'User', email: 'u@example.test' } } } }),
})

let respond: ((value: unknown) => void) | undefined

beforeEach(() => {
  localStorage.removeItem(ACCOUNT_ENTRY_HINT_KEY)
  sessionStorage.clear()
  clearTokens()
  setTokens('old-access', 'old-refresh')
  mocks.clearStore.mockClear()
  mocks.logout.mockReset().mockResolvedValue(undefined)
  mocks.login.mockClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { respond = resolve })))
})

afterEach(() => { vi.unstubAllGlobals(); clearTokens() })

describe('logout during refresh rotation', () => {
  it('clears pending GitHub OAuth state before logout completes', () => {
    const state = 'a'.repeat(43)
    saveAttempt({
      userId: 'u1',
      organizationId: '12345678-1234-4234-8234-123456789012',
      state,
      expiresAt: Date.now() + 60_000,
    })

    render(<AuthProvider><LogoutButton /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))

    expect(() => readAttempt('u1', state)).toThrow(
      'Missing connection attempt',
    )
  })

  it('revokes the newly rotated token when logout races refresh', async () => {
    render(<AuthProvider><LogoutButton /></AuthProvider>)
    expect(fetch).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
    expect(mocks.logout).not.toHaveBeenCalled()
    respond?.(payload('rotated-refresh'))
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledWith('rotated-refresh'))
    expect(mocks.logout).toHaveBeenCalledOnce()
    expect(getRefreshToken()).toBeNull()
  })

  it('keeps the browser logged out if rotated-token revocation fails', async () => {
    mocks.logout.mockImplementation(async (token: string) => {
      if (token === 'rotated-refresh') throw new Error('server unavailable')
    })
    render(<AuthProvider><LogoutButton /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
    respond?.(payload('rotated-refresh'))
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce())
    expect(getRefreshToken()).toBeNull()
  })

  it('revokes the original token when refresh fails before rotation', async () => {
    render(<AuthProvider><LogoutButton /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
    respond?.(Promise.reject(new Error('offline')))
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledWith('old-refresh'))
    expect(mocks.logout).toHaveBeenCalledOnce()
    expect(getRefreshToken()).toBeNull()
  })

  it('does not clear or replace a newer login when an old refresh finishes', async () => {
    render(<AuthProvider><LogoutButton /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
    await waitFor(() => expect(getRefreshToken()).toBe('other-refresh'))
    expect(localStorage.getItem(ACCOUNT_ENTRY_HINT_KEY)).toBe('1')
    const clearsBeforeOldResponse = mocks.clearStore.mock.calls.length
    respond?.(payload('rotated-refresh'))
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledWith('rotated-refresh'))
    expect(getRefreshToken()).toBe('other-refresh')
    expect(mocks.clearStore).toHaveBeenCalledTimes(clearsBeforeOldResponse)
  })
})


function RecoveryProbe() {
  const auth = useAuth()

  return (
    <>
      <p>
        {auth.isInitializing
          ? 'Restoring'
          : auth.isAuthenticated
            ? 'Authenticated'
            : auth.sessionRecoveryRequired
              ? 'Recovery required'
              : 'Signed out'}
      </p>
      <button onClick={auth.retrySessionRestore}>
        Retry session
      </button>
    </>
  )
}

describe('temporary session restoration failure', () => {
  it('preserves the refresh token after rate limiting and restores on retry', async () => {
    render(<AuthProvider><RecoveryProbe /></AuthProvider>)

    respond?.({
      status: 200,
      json: async () => ({
        errors: [{
          extensions: { code: 'TOO_MANY_REQUESTS' },
        }],
      }),
    })

    await screen.findByText('Recovery required')
    expect(getRefreshToken()).toBe('old-refresh')
    expect(fetch).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', {
      name: 'Retry session',
    }))

    await screen.findByText('Recovery required')
    expect(fetch).toHaveBeenCalledOnce()
    expect(getRefreshToken()).toBe('old-refresh')

    const clock = vi.spyOn(Date, 'now')
      .mockReturnValue(Date.now() + 60_001)

    try {
      fireEvent.click(screen.getByRole('button', {
        name: 'Retry session',
      }))

      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

      respond?.(payload('recovered-refresh'))

      await screen.findByText('Authenticated')
      expect(getRefreshToken()).toBe('recovered-refresh')
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps the session recoverable after temporary server failure', async () => {
    render(<AuthProvider><RecoveryProbe /></AuthProvider>)

    respond?.({ status: 503 })

    await screen.findByText('Recovery required')
    expect(getRefreshToken()).toBe('old-refresh')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('fails closed when the refresh token is actually rejected', async () => {
    render(<AuthProvider><RecoveryProbe /></AuthProvider>)

    respond?.({
      status: 200,
      json: async () => ({
        errors: [{
          extensions: { code: 'UNAUTHENTICATED' },
        }],
      }),
    })

    await screen.findByText('Signed out')
    expect(getRefreshToken()).toBeNull()
    expect(screen.queryByText('Recovery required')).toBeNull()
  })
})
