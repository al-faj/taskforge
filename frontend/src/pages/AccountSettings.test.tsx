import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import AccountSettings from './AccountSettings'

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  logout: vi.fn(),
  applyProfile: vi.fn(),
  version: vi.fn(),
}))

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: {
      id: 'synthetic-user',
      name: 'Synthetic User',
      email: 'user@example.invalid',
    },
    logout: mocks.logout,
    applyProfile: mocks.applyProfile,
  }),
}))

vi.mock('../lib/apollo', () => ({
  apolloClient: { mutate: mocks.mutate },
}))

vi.mock('../lib/auth-tokens', () => ({
  getSessionVersion: mocks.version,
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({
    data: {
      me: {
        id: 'synthetic-user',
        name: 'Synthetic User',
        email: 'user@example.invalid',
        createdAt: '2026-01-01T00:00:00Z',
      },
    },
  }),
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.logout.mockResolvedValue(undefined)
  mocks.version.mockReturnValue(1)
})

afterEach(cleanup)

function open() {
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <Routes>
        <Route path="/settings" element={<AccountSettings />} />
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

function passwordForm(
  current = 'SyntheticOld123!',
  next = 'SyntheticNew456!',
  confirmation = next,
) {
  fill('Current password', current)
  fill('New password', next)
  fill('Confirm new password', confirmation)
}

describe('Account settings', () => {

  it('prevents duplicate security submissions', async () => {
    let complete!: (value: {
      data: { changePassword: boolean }
    }) => void

    mocks.mutate.mockImplementation(() =>
      new Promise(resolve => { complete = resolve }),
    )

    open()
    passwordForm()

    const button = screen.getByRole('button', {
      name: 'Change password',
    })

    const form = button.closest('form')!

    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(mocks.mutate).toHaveBeenCalledTimes(1)

    complete({ data: { changePassword: true } })

    expect(await screen.findByText('Login page')).toBeTruthy()
    expect(mocks.logout).toHaveBeenCalledTimes(1)
  })

  it('rejects a profile response belonging to another user', async () => {
    mocks.mutate.mockResolvedValue({
      data: {
        updateProfile: {
          id: 'different-user',
          name: 'Different User',
          email: 'different@example.invalid',
        },
      },
    })

    open()
    fill('Full name', 'Updated User')

    fireEvent.click(screen.getByRole('button', {
      name: 'Save changes',
    }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.applyProfile).not.toHaveBeenCalled()
  })

  it('ignores a profile response from an expired session', async () => {
    mocks.mutate.mockImplementation(async () => {
      mocks.version.mockReturnValue(2)

      return {
        data: {
          updateProfile: {
            id: 'synthetic-user',
            name: 'Updated User',
            email: 'user@example.invalid',
          },
        },
      }
    })

    open()
    fill('Full name', 'Updated User')

    fireEvent.click(screen.getByRole('button', {
      name: 'Save changes',
    }))

    await waitFor(() => {
      expect((screen.getByRole('button', {
        name: 'Save changes',
      }) as HTMLButtonElement).disabled).toBe(false)
    })

    expect(mocks.applyProfile).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not clear authentication when password change is unsuccessful', async () => {
    mocks.mutate.mockResolvedValue({
      data: { changePassword: false },
    })

    open()
    passwordForm()

    fireEvent.click(screen.getByRole('button', {
      name: 'Change password',
    }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.logout).not.toHaveBeenCalled()
    expect(screen.queryByText('Login page')).toBeNull()
  })

  it('renders a read-only registered email', () => {
    open()

    const email = screen.getByLabelText('Email address') as HTMLInputElement

    expect(email.value).toBe('user@example.invalid')
    expect(email.readOnly).toBe(true)
    expect(screen.getByText(/Member since/)).toBeTruthy()
  })

  it('updates the profile without sending a user identifier', async () => {
    const profile = {
      id: 'synthetic-user',
      name: 'Updated User',
      email: 'user@example.invalid',
    }

    mocks.mutate.mockResolvedValue({
      data: { updateProfile: profile },
    })

    open()
    fill('Full name', 'Updated User')

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('status')).toBeTruthy()

    expect(mocks.mutate.mock.calls[0][0].variables).toEqual({
      input: { name: 'Updated User' },
    })

    expect(mocks.applyProfile).toHaveBeenCalledWith(profile, 1)
  })

  it('rejects invalid profile names', async () => {
    open()
    fill('Full name', '<script>')

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('rejects mismatched new passwords', async () => {
    open()
    passwordForm('SyntheticOld123!', 'SyntheticNew456!', 'different')

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    expect((await screen.findByRole('alert')).textContent)
      .toContain('Passwords do not match')

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('rejects oversized UTF-8 passwords', async () => {
    open()
    passwordForm('SyntheticOld123!', 'é'.repeat(40))

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    expect((await screen.findByRole('alert')).textContent)
      .toContain('72 UTF-8 bytes')

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('changes the password and clears local authentication', async () => {
    mocks.mutate.mockResolvedValue({
      data: { changePassword: true },
    })

    open()
    passwordForm()

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    expect(await screen.findByText('Login page')).toBeTruthy()
    expect(mocks.logout).toHaveBeenCalledTimes(1)

    expect(mocks.mutate.mock.calls[0][0].fetchPolicy).toBe('no-cache')
  })

  it('requires password confirmation for global sign out', async () => {
    open()

    fireEvent.click(screen.getByRole('button', {
      name: 'Sign out from all devices',
    }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('revokes sessions and returns to login', async () => {
    mocks.mutate.mockResolvedValue({
      data: { signOutAllDevices: true },
    })

    open()
    fill('Confirm your password', 'SyntheticOld123!')

    fireEvent.click(screen.getByRole('button', {
      name: 'Sign out from all devices',
    }))

    expect(await screen.findByText('Login page')).toBeTruthy()
    expect(mocks.logout).toHaveBeenCalledTimes(1)
  })

  it('never exposes internal error details', async () => {
    mocks.mutate.mockRejectedValue(
      new Error('Synthetic private database information'),
    )

    open()
    passwordForm()

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText(/private database information/)).toBeNull()
    expect(mocks.logout).not.toHaveBeenCalled()
  })

  it('does not sign out a newer session after a stale response', async () => {
    mocks.mutate.mockImplementation(async () => {
      mocks.version.mockReturnValue(2)
      return { data: { changePassword: true } }
    })

    open()
    passwordForm()

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))

    await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Change password' })
      expect((button as HTMLButtonElement).disabled).toBe(false)
    })

    expect(mocks.logout).not.toHaveBeenCalled()
    expect(screen.queryByText('Login page')).toBeNull()
  })
})
