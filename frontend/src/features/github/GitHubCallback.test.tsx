import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import GitHubCallback from './GitHubCallback'
import { saveAttempt } from './github-oauth'

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  auth: vi.fn(),
  version: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({ mutate: mocks.mutate }),
}))

vi.mock('../../auth/useAuth', () => ({
  useAuth: mocks.auth,
}))

vi.mock('../../lib/auth-tokens', () => ({
  getSessionVersion: mocks.version,
}))

const state = 'a'.repeat(43)
const organizationId =
  '12345678-1234-4234-8234-123456789012'

function setup(
  search = `?state=${state}&code=synthetic-code`,
) {
  window.history.replaceState(
    null,
    '',
    `/github/callback${search}`,
  )

  render(
    <MemoryRouter>
      <GitHubCallback />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('VITE_GITHUB_INTEGRATION_ENABLED', 'true')

  sessionStorage.clear()

  mocks.version.mockReturnValue(1)
  mocks.auth.mockReturnValue({
    user: { id: 'synthetic-user' },
    isAuthenticated: true,
    isInitializing: false,
  })

  saveAttempt({
    userId: 'synthetic-user',
    organizationId,
    state,
    installationId: '123',
    expiresAt: Date.now() + 600_000,
  })

  mocks.mutate.mockResolvedValue({
    data: {
      completeGitHubConnection: {
        id: 'connection-id',
        organizationId,
        status: 'ACTIVE',
      },
    },
  })
})

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllEnvs()
  window.history.replaceState(null, '', '/')
})

describe('GitHub OAuth callback component', () => {
  it('completes the verified authorization stage', async () => {
    setup()

    expect(window.location.search).toBe('')

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue' }),
    )

    expect(
      await screen.findByText('GitHub connected successfully.'),
    ).toBeTruthy()

    expect(mocks.mutate).toHaveBeenCalledTimes(1)

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        fetchPolicy: 'no-cache',
        variables: {
          input: {
            organizationId,
            installationId: '123',
            state,
            code: 'synthetic-code',
          },
        },
      }),
    )
  })

  it('rejects mismatched OAuth state', async () => {
    setup(`?state=${'b'.repeat(43)}&code=test`)

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue' }),
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('rejects callback attempts belonging to another user', async () => {
    mocks.auth.mockReturnValue({
      user: { id: 'another-user' },
      isAuthenticated: true,
      isInitializing: false,
    })

    setup()

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue' }),
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('does not complete authorization without authentication', () => {
    mocks.auth.mockReturnValue({
      user: null,
      isAuthenticated: false,
      isInitializing: false,
    })

    setup()

    expect(screen.queryByRole('button', { name: 'Continue' }))
      .toBeNull()

    expect(window.location.search).toBe('')
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('does not authorize when the feature is disabled', () => {
    vi.stubEnv('VITE_GITHUB_INTEGRATION_ENABLED', 'false')

    setup()

    expect(screen.queryByRole('button', { name: 'Continue' }))
      .toBeNull()

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('does not expose provider error details', async () => {
    mocks.mutate.mockRejectedValueOnce(
      new Error('synthetic-private-provider-error'),
    )

    setup()

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue' }),
    )

    expect(await screen.findByRole('alert')).toBeTruthy()

    expect(screen.queryByText('synthetic-private-provider-error'))
      .toBeNull()
  })
})
