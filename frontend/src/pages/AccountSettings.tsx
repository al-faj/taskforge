import PasswordInput from '../components/PasswordInput'
import { requestEmailVerification } from '../lib/email-verification'
import { useRef, useState, type FormEvent } from 'react'
import { gql } from '@apollo/client'
import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { useQuery } from '@apollo/client/react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import type { User } from '../auth/AuthContext'
import { apolloClient } from '../lib/apollo'
import { getSessionVersion } from '../lib/auth-tokens'
import {
  validateFullName,
  validateLoginPassword,
  validatePassword,
} from '../utils/validation'
import { ProfilePhoto } from '../components/ProfilePhoto'
import './AccountSettings.css'

const ME = gql`
  query AccountSettingsProfile {
    me { id name email createdAt }
    emailVerified
  }
`

const UPDATE_PROFILE = gql`
  mutation UpdateProfile($input: UpdateProfileInput!) {
    updateProfile(input: $input) { id name email }
  }
`

const CHANGE_PASSWORD = gql`
  mutation ChangePassword($input: ChangePasswordInput!) {
    changePassword(input: $input)
  }
`

const SIGN_OUT_ALL = gql`
  mutation SignOutAllDevices($input: SignOutAllDevicesInput!) {
    signOutAllDevices(input: $input)
  }
`

type Action = 'profile' | 'password' | 'sessions'

function SectionIcon({ kind }: { kind: Action }) {
  return (
    <span className="settings-icon" aria-hidden="true">
      <svg
        width="21"
        height="21"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {kind === 'profile' ? (
          <>
            <circle cx="12" cy="8" r="3.5" />
            <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
          </>
        ) : kind === 'password' ? (
          <>
            <rect x="5" y="10" width="14" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
          </>
        ) : (
          <>
            <path d="M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" />
            <path d="m9 12 2 2 4-4" />
          </>
        )}
      </svg>
    </span>
  )
}

function safeError(error: unknown, action: Action): string {
  if (CombinedGraphQLErrors.is(error)) {
    const errors = error.errors

    if (errors.some(item =>
      item.extensions?.code === 'TOO_MANY_REQUESTS'
    )) {
      return 'Too many requests. Please try again later.'
    }

    if (errors.some(item =>
      item.message === 'Invalid email or password'
    )) {
      return 'Your current password is incorrect.'
    }

    if (errors.some(item =>
      item.message === 'Invalid new password'
    )) {
      return 'Choose a valid and different new password.'
    }
  }

  return action === 'profile'
    ? 'Unable to update your profile. Please try again.'
    : 'Unable to complete this security action. Please try again.'
}

export default function AccountSettings() {
  const { user, logout, applyProfile } = useAuth()
  const navigate = useNavigate()

  const [name, setName] = useState(user?.name ?? '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [sessionPassword, setSessionPassword] = useState('')

  const [busy, setBusy] = useState<Action | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [notice, setNotice] = useState<{
    action: Action
    message: string
    error: boolean
  } | null>(null)

  const inFlight = useRef(false)

  const { data, refetch } = useQuery<{
    me: User & { createdAt: string }
    emailVerified: boolean
  }>(ME, {
    skip: !user,
    fetchPolicy: 'no-cache',
  })

  const accountDate = data?.me.id === user?.id
    ? data?.me.createdAt
    : undefined

  function feedback(action: Action, message: string, error = true) {
    setNotice({ action, message, error })
  }

  async function execute(
    action: Action,
    request: (version: number) => Promise<void>,
  ) {
    if (inFlight.current || photoBusy || !user) return

    const version = getSessionVersion()

    inFlight.current = true
    setBusy(action)
    setNotice(null)

    try {
      await request(version)
    } catch (error) {
      if (version === getSessionVersion()) {
        feedback(action, safeError(error, action))
      }
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  function finishSecurityAction(version: number, message: string) {
    if (version !== getSessionVersion()) return

    setCurrentPassword('')
    setNewPassword('')
    setConfirmation('')
    setSessionPassword('')

    // Existing logout clears local authentication immediately.
    void logout().catch(() => undefined)

    navigate('/login', {
      replace: true,
      state: { message },
    })
  }

  const verificationStatus = data?.me.id === user?.id
    ? data?.emailVerified
    : undefined

  function resendVerification() {
    if (inFlight.current || photoBusy || !user) return

    void execute('profile', async version => {
      const result = await requestEmailVerification(user.email)

      if (version !== getSessionVersion()) return

      if (result === 'success') {
        feedback(
          'profile',
          'If verification is required, a link will be sent to your email.',
          false,
        )
      } else if (result === 'throttled') {
        feedback('profile', 'Too many requests. Please try again later.')
      } else {
        feedback('profile', 'Unable to request verification. Please try again.')
      }
    })
  }

  function refreshVerificationStatus() {
    void execute('profile', async version => {
      await refetch()

      if (version === getSessionVersion()) {
        feedback('profile', 'Account status refreshed.', false)
      }
    })
  }

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current || photoBusy || !user) return

    const normalized = name.trim()
    const validation = validateFullName(normalized)

    if (!validation.valid) {
      feedback('profile', validation.message)
      return
    }

    void execute('profile', async version => {
      const result = await apolloClient.mutate<{
        updateProfile: User
      }>({
        mutation: UPDATE_PROFILE,
        variables: { input: { name: normalized } },
        fetchPolicy: 'no-cache',
      })

      const profile = result.data?.updateProfile

      if (version !== getSessionVersion()) return

      if (!profile || profile.id !== user.id) {
        throw new Error('Profile update failed')
      }

      applyProfile(profile, version)
      setName(profile.name)
      feedback('profile', 'Your profile has been updated.', false)
    })
  }

  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current || photoBusy) return

    const current = validateLoginPassword(currentPassword)
    const next = validatePassword(newPassword)

    if (!current.valid) {
      feedback('password', 'Enter your current password.')
      return
    }

    if (!next.valid) {
      feedback('password', next.message)
      return
    }

    if (newPassword !== confirmation) {
      feedback('password', 'Passwords do not match.')
      return
    }

    if (currentPassword === newPassword) {
      feedback('password', 'Choose a different new password.')
      return
    }

    void execute('password', async version => {
      const result = await apolloClient.mutate<{
        changePassword: boolean
      }>({
        mutation: CHANGE_PASSWORD,
        variables: {
          input: { currentPassword, newPassword },
        },
        fetchPolicy: 'no-cache',
      })

      if (result.data?.changePassword !== true) {
        throw new Error('Password change failed')
      }

      finishSecurityAction(
        version,
        'Password changed successfully. Sign in with your new password.',
      )
    })
  }

  function signOutAll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current || photoBusy) return

    if (!validateLoginPassword(sessionPassword).valid) {
      feedback('sessions', 'Enter your password to confirm.')
      return
    }

    void execute('sessions', async version => {
      const result = await apolloClient.mutate<{
        signOutAllDevices: boolean
      }>({
        mutation: SIGN_OUT_ALL,
        variables: {
          input: { password: sessionPassword },
        },
        fetchPolicy: 'no-cache',
      })

      if (result.data?.signOutAllDevices !== true) {
        throw new Error('Session revocation failed')
      }

      finishSecurityAction(
        version,
        'You have been signed out from all devices.',
      )
    })
  }

  function renderNotice(action: Action) {
    if (notice?.action !== action) return null

    return (
      <p
        className={`settings-notice ${notice.error ? 'is-error' : 'is-success'}`}
        role={notice.error ? 'alert' : 'status'}
      >
        {notice.message}
      </p>
    )
  }

  return (
    <div className="settings-page">
      <div className="settings-heading">
        <p className="settings-eyebrow">Your workspace</p>
        <h1>Account settings</h1>
        <p>Manage your profile, password and account security.</p>
      </div>

      <section className="settings-card" aria-labelledby="profile-heading">
        <div className="settings-card-heading">
          <SectionIcon kind="profile" />
          <div>
            <h2 id="profile-heading">Personal profile</h2>
            <p>Manage your identity across workspaces.</p>
          </div>
        </div>

        {user && (
          <ProfilePhoto
            key={user.id}
            userId={user.id}
            name={user.name}
            disabled={busy !== null}
            onBusyChange={setPhotoBusy}
          />
        )}

        <div className="settings-profile">

          <div className="min-w-0">
            <strong>{user?.name}</strong>
            <p className="break-all">{user?.email}</p>
          </div>
        </div>

        <form onSubmit={saveProfile} noValidate className="settings-form">
          <label htmlFor="settings-name">Full name</label>
          <input
            id="settings-name"
            autoComplete="name"
            maxLength={60}
            value={name}
            disabled={busy !== null || photoBusy}
            onChange={event => setName(event.target.value)}
          />

          <label htmlFor="settings-email">Email address</label>
          <input
            id="settings-email"
            type="email"
            value={user?.email ?? ''}
            readOnly
          />

          <p className="settings-helper">
            Your registered email address cannot be changed here.
          </p>

          {accountDate && !Number.isNaN(Date.parse(accountDate)) && (
            <p className="settings-helper">
              Member since {new Date(accountDate).toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })}
            </p>
          )}

          <div className="settings-email-status">
            <span
              className={
                verificationStatus === true
                  ? 'settings-verification-badge is-verified'
                  : 'settings-verification-badge'
              }
            >
              {verificationStatus === true
                ? 'Email verified'
                : verificationStatus === false
                  ? 'Email not verified'
                  : 'Verification status unavailable'}
            </span>

            {verificationStatus === false && (
              <button
                type="button"
                disabled={busy !== null || photoBusy}
                className="settings-inline-action"
                onClick={resendVerification}
              >
                Send verification email
              </button>
            )}

            {verificationStatus !== true && (
              <button
                type="button"
                disabled={busy !== null || photoBusy}
                className="settings-inline-action"
                onClick={refreshVerificationStatus}
              >
                Refresh status
              </button>
            )}
          </div>

          {renderNotice('profile')}

          <button
            className="settings-primary"
            disabled={busy !== null || photoBusy || name.trim() === user?.name}
            type="submit"
          >
            {busy === 'profile' ? 'Saving…' : 'Save changes'}
          </button>
        </form>
      </section>

      <section className="settings-card" aria-labelledby="password-heading">
        <div className="settings-card-heading">
          <SectionIcon kind="password" />
          <div>
            <h2 id="password-heading">Change password</h2>
            <p>Choose a strong password to protect your account.</p>
          </div>
        </div>

        <form onSubmit={changePassword} noValidate className="settings-form">
          <label htmlFor="settings-current-password">Current password</label>
          <PasswordInput
            id="settings-current-password"
            autoComplete="current-password"
            value={currentPassword}
            disabled={busy !== null || photoBusy}
            onChange={event => setCurrentPassword(event.target.value)}
          />

          <label htmlFor="settings-new-password">New password</label>
          <PasswordInput
            id="settings-new-password"
            autoComplete="new-password"
            value={newPassword}
            disabled={busy !== null || photoBusy}
            onChange={event => setNewPassword(event.target.value)}
          />

          <label htmlFor="settings-confirm-password">Confirm new password</label>
          <PasswordInput
            id="settings-confirm-password"
            autoComplete="new-password"
            value={confirmation}
            disabled={busy !== null || photoBusy}
            onChange={event => setConfirmation(event.target.value)}
          />

          <p className="settings-helper">
            Use at least 8 characters and no more than 72 UTF-8 bytes.
            Changing your password signs you out on every device.
          </p>

          {renderNotice('password')}

          <button
            type="submit"
            className="settings-primary"
            disabled={busy !== null || photoBusy}
          >
            {busy === 'password' ? 'Updating…' : 'Change password'}
          </button>
        </form>
      </section>

      <section className="settings-card" aria-labelledby="sessions-heading">
        <div className="settings-card-heading">
          <SectionIcon kind="sessions" />
          <div>
            <h2 id="sessions-heading">Account security</h2>
            <p>Revoke active sessions across all your devices.</p>
          </div>
        </div>

        <form onSubmit={signOutAll} noValidate className="settings-form">
          <label htmlFor="settings-session-password">
            Confirm your password
          </label>
          <PasswordInput
            id="settings-session-password"
            type="password"
            autoComplete="current-password"
            value={sessionPassword}
            disabled={busy !== null || photoBusy}
            onChange={event => setSessionPassword(event.target.value)}
          />

          <p className="settings-helper">
            All existing access and refresh sessions will be revoked,
            including this browser.
          </p>

          {renderNotice('sessions')}

          <button
            type="submit"
            className="settings-danger"
            disabled={busy !== null || photoBusy}
          >
            {busy === 'sessions'
              ? 'Signing out…'
              : 'Sign out from all devices'}
          </button>
        </form>
      </section>
    </div>
  )
}
