import PasswordInput from '../components/PasswordInput'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Logo } from '../components/Logo'
import { readResetToken } from '../lib/password-recovery'
import {
  requestEmailVerification,
  verifyEmail,
} from '../lib/email-verification'
import {
  validateEmail,
  validateLoginPassword,
} from '../utils/validation'
import './AccountSettings.css'

const genericResendMessage =
  'If your account requires verification, a verification link will be sent to your email address.'

export default function EmailVerification() {
  const location = useLocation()
  const navigate = useNavigate()

  const [previousHash, setPreviousHash] = useState(location.hash)
  const [token, setToken] = useState(() => readResetToken(location.hash))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [verified, setVerified] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const requestEpoch = useRef(0)

  const registrationMessage =
    (location.state as { message?: unknown } | null)?.message

  const signupMessage =
    registrationMessage === 'Account created successfully. Please verify your email address.' ||
    registrationMessage === 'Your account has been created. Verify your email to access the invited organization.'
      ? registrationMessage
      : ''

  useLayoutEffect(() => {
    if (location.hash) requestEpoch.current += 1
  }, [location.hash])

  // Keep tokens only in component memory, never in persistent storage.
  if (location.hash !== previousHash) {
    setPreviousHash(location.hash)

    if (location.hash) {
      setToken(readResetToken(location.hash))
      setPassword('')
      setVerified(false)
      setNotice('')
      setError('')
    }
  }

  useEffect(() => {
    if (location.hash || location.search) {
      navigate('/verify-email', {
        replace: true,
      })
    }
  }, [location.hash, location.search, navigate])

  async function resend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current) return

    setError('')
    setNotice('')

    const normalized = email.trim().toLowerCase()
    const validation = validateEmail(normalized)

    if (!validation.valid) {
      setError(validation.message)
      return
    }

    const epoch = requestEpoch.current

    inFlight.current = true
    setBusy(true)

    try {
      const result = await requestEmailVerification(normalized)

      if (epoch !== requestEpoch.current) return

      if (result === 'success') {
        setNotice(genericResendMessage)
      } else if (result === 'throttled') {
        setError('Too many requests. Please try again later.')
      } else {
        setError('Unable to request verification. Please try again.')
      }
    } catch {
      if (epoch === requestEpoch.current) {
        setError('Unable to request verification. Please try again.')
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current || !token) return

    setError('')
    setNotice('')

    if (!validateLoginPassword(password).valid) {
      setError('Enter your account password.')
      return
    }

    const epoch = requestEpoch.current

    inFlight.current = true
    setBusy(true)

    try {
      const result = await verifyEmail(token, password)

      if (epoch !== requestEpoch.current) return

      if (result === 'success') {
        setToken('')
        setVerified(true)
        setNotice('Your email address has been successfully verified.')
      } else if (result === 'invalid') {
        setToken('')
        setError('This link is invalid or expired. Request a new link.')
      } else if (result === 'incorrect-password') {
        setError('Your account password is incorrect.')
      } else if (result === 'throttled') {
        setError('Too many requests. Please try again later.')
      } else {
        setError('Unable to verify your email. Please try again.')
      }
    } catch {
      if (epoch === requestEpoch.current) {
        setError('Unable to verify your email. Please try again.')
      }
    } finally {
      if (epoch === requestEpoch.current) {
        setPassword('')
      }

      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--app-bg)] px-5 py-10">
      <section className="settings-page max-w-md">
        <Link
          to="/"
          className="mb-8 flex cursor-pointer items-center justify-center gap-3"
        >
          <Logo className="size-20" />
          <span className="text-xl font-semibold tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>
        </Link>

        <div className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="5" width="18" height="14" rx="3" />
                <path d="m3 7 9 6 9-6" />
              </svg>
            </span>
            <div>
              <h1 className="text-xl font-semibold">
                {verified ? 'Email verified' : 'Verify your email'}
              </h1>
              <p>
                {verified
                  ? 'Your account is ready.'
                  : 'Protect your TaskForge account.'}
              </p>
            </div>
          </div>

          {signupMessage && !token && !verified && !notice && !error && (
            <p role="status" className="settings-notice is-success mb-4">
              {signupMessage}
            </p>
          )}

          {error && (
            <p role="alert" className="settings-notice is-error mb-4">
              {error}
            </p>
          )}

          {notice && (
            <p role="status" className="settings-notice is-success mb-4">
              {notice}
            </p>
          )}

          {verified ? (
            <Link
              to="/login"
              className="settings-primary inline-flex items-center justify-center"
            >
              Continue to sign in
            </Link>
          ) : token ? (
            <form className="settings-form" onSubmit={confirm} noValidate>
              <p className="settings-helper">
                Confirm your password to verify your email address.
              </p>

              <label htmlFor="verify-account-password">
                Account password
              </label>

              <PasswordInput
                id="verify-account-password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={event => setPassword(event.target.value)}
              />

              <button
                type="submit"
                className="settings-primary"
                disabled={busy}
              >
                {busy ? 'Verifying…' : 'Verify email'}
              </button>

              <button
                type="button"
                disabled={busy}
                className="cursor-pointer text-sm underline disabled:cursor-not-allowed"
                onClick={() => {
                  setToken('')
                  setPassword('')
                  setError('')
                  setNotice('')
                }}
              >
                Request a new link
              </button>
            </form>
          ) : (
            <form className="settings-form" onSubmit={resend} noValidate>
              <p className="settings-helper">
                Check your inbox and spam folder for a verification link.
                If you did not receive one, request another below.
              </p>

              <label htmlFor="verification-email">Email address</label>

              <input
                id="verification-email"
                type="email"
                autoComplete="email"
                maxLength={254}
                value={email}
                disabled={busy}
                onChange={event => setEmail(event.target.value)}
              />

              <button
                type="submit"
                className="settings-primary"
                disabled={busy}
              >
                {busy ? 'Requesting…' : 'Send verification link'}
              </button>
            </form>
          )}

          {!verified && (
            <Link
              to="/login"
              className="mt-6 inline-block cursor-pointer text-sm text-[var(--settings-accent)]"
            >
              Back to sign in
            </Link>
          )}
        </div>
      </section>
    </main>
  )
}
