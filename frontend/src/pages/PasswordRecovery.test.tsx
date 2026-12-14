import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom'
import {
  ForgotPassword,
  ResetPassword,
} from './PasswordRecovery'

const { logout } = vi.hoisted(() => ({
  logout: vi.fn(),
}))

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    logout,
    isInitializing: false,
  }),
}))

const fetchMock = vi.fn()
const token = 'a'.repeat(64)

beforeEach(() => {
  fetchMock.mockReset()
  logout.mockReset()
  logout.mockResolvedValue(undefined)
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function respond(payload: object) {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => payload,
  })
}

function LocationProbe() {
  const location = useLocation()

  return (
    <span data-testid="location">
      {location.pathname}{location.search}{location.hash}
    </span>
  )
}

function LoginProbe() {
  const location = useLocation()

  return (
    <p>
      {(location.state as { message?: string } | null)?.message}
    </p>
  )
}

function open(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  )
}

function enterPasswords(password: string, confirmation = password) {
  fireEvent.change(screen.getByLabelText('New password'), {
    target: { value: password },
  })

  fireEvent.change(screen.getByLabelText('Confirm password'), {
    target: { value: confirmation },
  })
}

describe('Forgot password', () => {
  it('validates email before sending a request', async () => {
    open('/forgot-password')

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'invalid-email' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Send reset link',
    }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requests recovery without sending authentication headers', async () => {
    respond({ data: { forgotPassword: true } })

    open('/forgot-password')

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'USER@example.com' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Send reset link',
    }))

    expect(await screen.findByRole('status')).toBeTruthy()

    const options = fetchMock.mock.calls[0][1]

    expect(options.headers).toEqual({
      'Content-Type': 'application/json',
    })

    expect(options.credentials).toBe('omit')
    expect(options.cache).toBe('no-store')
    expect(options.referrerPolicy).toBe('no-referrer')

    expect(JSON.parse(options.body).variables).toEqual({
      input: { email: 'user@example.com' },
    })

    expect(screen.getByRole('status').textContent)
      .toContain('If an account exists')
  })

  it('displays a safe rate-limit message', async () => {
    respond({
      errors: [{
        message: 'Synthetic private server details',
        extensions: { code: 'TOO_MANY_REQUESTS' },
      }],
    })

    open('/forgot-password')

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'user@example.com' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Send reset link',
    }))

    expect((await screen.findByRole('alert')).textContent)
      .toBe('Too many requests. Please try again later.')

    expect(screen.queryByText('Synthetic private server details'))
      .toBeNull()
  })

  it('handles network failures without exposing internal errors', async () => {
    fetchMock.mockRejectedValue(new Error('Synthetic private error'))

    open('/forgot-password')

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'user@example.com' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Send reset link',
    }))

    expect((await screen.findByRole('alert')).textContent)
      .toBe('Unable to request a reset link. Please try again later.')
  })
})

describe('Reset password', () => {
  it('rejects malformed reset links', () => {
    open('/reset-password#token=invalid')

    expect(screen.getByText('Invalid or expired link')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not accept a token from the URL query string', () => {
    open('/reset-password?token=' + token)

    expect(screen.getByText('Invalid or expired link')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('removes the token fragment from the visible route', async () => {
    open('/reset-password#token=' + token)

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent)
        .toBe('/reset-password')
    })

    expect(screen.getByLabelText('New password')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects mismatched passwords before contacting the server', async () => {
    open('/reset-password#token=' + token)

    enterPasswords('Synthetic123!', 'Different123!')

    fireEvent.click(screen.getByRole('button', {
      name: 'Reset password',
    }))

    expect((await screen.findByRole('alert')).textContent)
      .toBe('Passwords do not match.')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('enforces the existing UTF-8 password length policy', async () => {
    open('/reset-password#token=' + token)

    enterPasswords('é'.repeat(40))

    fireEvent.click(screen.getByRole('button', {
      name: 'Reset password',
    }))

    expect((await screen.findByRole('alert')).textContent)
      .toContain('72 UTF-8 bytes')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('resets the password, clears the session and returns to login', async () => {
    respond({ data: { resetPassword: true } })

    open('/reset-password#token=' + token)

    enterPasswords('Synthetic123!')

    fireEvent.click(screen.getByRole('button', {
      name: 'Reset password',
    }))

    expect(await screen.findByText(
      'Password reset successfully. Sign in with your new password.',
    )).toBeTruthy()

    expect(logout).toHaveBeenCalledTimes(1)

    const options = fetchMock.mock.calls[0][1]

    expect(JSON.parse(options.body).variables).toEqual({
      input: {
        token,
        password: 'Synthetic123!',
      },
    })

    expect(screen.getByTestId('location').textContent)
      .toBe('/login')
  })

  it('offers a new link when the server rejects an expired token', async () => {
    respond({
      errors: [{
        message: 'Invalid or expired password reset token',
      }],
    })

    open('/reset-password#token=' + token)

    enterPasswords('Synthetic123!')

    fireEvent.click(screen.getByRole('button', {
      name: 'Reset password',
    }))

    expect(await screen.findByText('Invalid or expired link'))
      .toBeTruthy()

    expect(screen.getByRole('link', {
      name: 'Request a new reset link',
    })).toBeTruthy()

    expect(logout).not.toHaveBeenCalled()
  })
})
