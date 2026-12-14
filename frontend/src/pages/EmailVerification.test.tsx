import {
  act,
  cleanup,
  waitFor,
  fireEvent,
  render,
  screen,
} from '@testing-library/react'
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import EmailVerification from './EmailVerification'

const mocks = vi.hoisted(() => ({
  resend: vi.fn(),
  verify: vi.fn(),
}))

vi.mock('../lib/email-verification', () => ({
  requestEmailVerification: mocks.resend,
  verifyEmail: mocks.verify,
}))

const token = 'a'.repeat(64)
const password = 'SyntheticPassword123!'

function LocationProbe() {
  const location = useLocation()

  return (
    <div data-testid="location">
      {location.pathname}{location.search}{location.hash}
    </div>
  )
}

function NewLinkButton() {
  const navigate = useNavigate()

  return (
    <button onClick={() => navigate(
      '/verify-email#token=' + 'b'.repeat(64)
    )}>
      Open another verification link
    </button>
  )
}

function open(url = '/verify-email') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <LocationProbe />
      <NewLinkButton />
      <Routes>
        <Route path="/verify-email" element={<EmailVerification />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), {
    target: { value },
  })
}

function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Verify email' }))
}

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(cleanup)

describe('Email verification', () => {

  it('ignores an older verification response when another link is opened', async () => {
    let complete!: (value: string) => void

    mocks.verify.mockImplementation(() =>
      new Promise(resolve => { complete = resolve }),
    )

    open(`/verify-email#token=${token}`)
    fill('Account password', password)
    confirm()

    fireEvent.click(screen.getByRole('button', {
      name: 'Open another verification link',
    }))

    await act(async () => {
      complete('success')
    })

    await waitFor(() => {
      expect((screen.getByRole('button', {
        name: 'Verify email',
      }) as HTMLButtonElement).disabled).toBe(false)
    })

    expect(screen.queryByText('Email verified')).toBeNull()

    mocks.verify.mockResolvedValue('success')

    fill('Account password', password)
    confirm()

    expect(await screen.findByRole('status')).toBeTruthy()

    expect(mocks.verify).toHaveBeenLastCalledWith(
      'b'.repeat(64),
      password,
    )
  })

  it('removes the verification token from the browser location', () => {
    open(`/verify-email#token=${token}`)

    expect(screen.getByTestId('location').textContent)
      .toBe('/verify-email')

    expect(screen.getByLabelText('Account password')).toBeTruthy()
  })

  it('does not accept a token in query parameters', () => {
    open(`/verify-email?token=${token}`)

    expect(screen.getByTestId('location').textContent)
      .toBe('/verify-email')

    expect(screen.queryByLabelText('Account password')).toBeNull()
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  it('requires password confirmation', async () => {
    open(`/verify-email#token=${token}`)
    confirm()

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  it('verifies an account and clears the password form', async () => {
    mocks.verify.mockResolvedValue('success')

    open(`/verify-email#token=${token}`)
    fill('Account password', password)
    confirm()

    expect(await screen.findByRole('status')).toBeTruthy()
    expect(mocks.verify).toHaveBeenCalledWith(token, password)
    expect(screen.queryByLabelText('Account password')).toBeNull()

    fireEvent.click(screen.getByRole('link', {
      name: 'Continue to sign in',
    }))

    expect(await screen.findByText('Login page')).toBeTruthy()
  })

  it('offers a new link after token expiration', async () => {
    mocks.verify.mockResolvedValue('invalid')

    open(`/verify-email#token=${token}`)
    fill('Account password', password)
    confirm()

    expect((await screen.findByRole('alert')).textContent)
      .toContain('invalid or expired')

    expect(screen.getByLabelText('Email address')).toBeTruthy()
  })

  it('rejects incorrect passwords without retaining them', async () => {
    mocks.verify.mockResolvedValue('incorrect-password')

    open(`/verify-email#token=${token}`)
    fill('Account password', password)
    confirm()

    expect((await screen.findByRole('alert')).textContent)
      .toContain('incorrect')

    expect((screen.getByLabelText('Account password') as HTMLInputElement).value)
      .toBe('')
  })

  it('provides a generic resend response', async () => {
    mocks.resend.mockResolvedValue('success')

    open()
    fill('Email address', 'USER@example.invalid')

    fireEvent.click(screen.getByRole('button', {
      name: 'Send verification link',
    }))

    expect((await screen.findByRole('status')).textContent)
      .toContain('If your account requires verification')

    expect(mocks.resend).toHaveBeenCalledWith('user@example.invalid')
  })

  it('rejects invalid resend email addresses', async () => {
    open()
    fill('Email address', 'invalid-email')

    fireEvent.click(screen.getByRole('button', {
      name: 'Send verification link',
    }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.resend).not.toHaveBeenCalled()
  })

  it('handles rate limiting without revealing server details', async () => {
    mocks.resend.mockResolvedValue('throttled')

    open()
    fill('Email address', 'user@example.invalid')

    fireEvent.click(screen.getByRole('button', {
      name: 'Send verification link',
    }))

    expect((await screen.findByRole('alert')).textContent)
      .toContain('Too many requests')
  })

  it('prevents duplicate verification submissions', async () => {
    let complete!: (result: string) => void

    mocks.verify.mockImplementation(() =>
      new Promise(resolve => { complete = resolve }),
    )

    open(`/verify-email#token=${token}`)
    fill('Account password', password)

    const form = screen.getByRole('button', {
      name: 'Verify email',
    }).closest('form')!

    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(mocks.verify).toHaveBeenCalledTimes(1)

    complete('success')

    expect(await screen.findByRole('status')).toBeTruthy()
  })
})
