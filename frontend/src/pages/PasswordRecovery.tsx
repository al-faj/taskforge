import PasswordInput from '../components/PasswordInput'
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import {
  Link,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { Logo } from '../components/Logo'
import { useAuth } from '../auth/useAuth'
import {
  validateEmail,
  validatePassword,
} from '../utils/validation'
import {
  readResetToken,
  requestPasswordReset,
  resetPassword,
} from '../lib/password-recovery'

const GENERIC_SUCCESS =
  'If an account exists with this email address, you will receive a password reset link shortly.'

const inputClass =
  'w-full rounded-full border border-white/10 bg-[#0a0a0a]/50 px-5 py-3 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20 disabled:opacity-60'

const buttonClass =
  'w-full cursor-pointer rounded-xl bg-white px-6 py-3 text-sm font-medium text-zinc-900 transition hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-teal-400 disabled:cursor-not-allowed disabled:opacity-60'

const linkClass =
  'cursor-pointer font-medium text-teal-400 transition hover:text-teal-300 focus-visible:outline-2 focus-visible:outline-teal-400'

function RecoveryLayout({
  heading,
  description,
  children,
}: {
  heading: string
  description: string
  children: ReactNode
}) {
  return (
    <main className="auth-page relative flex min-h-screen items-center justify-center overflow-hidden bg-[#050505] px-5 py-10 text-zinc-300">
      <div className="bg-grid-pattern absolute inset-0 -z-10" />

      <section className="w-full max-w-md">
        <Link
          to="/"
          className="mb-8 flex cursor-pointer items-center justify-center gap-3"
        >
          <Logo className="size-28" />
          <span className="text-2xl font-semibold text-white tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>
        </Link>

        <div className="rounded-3xl border border-white/10 bg-[#0a0a0a] p-7 sm:p-9">
          <p className="text-[11px] font-medium uppercase tracking-[0.2em] text-teal-400">
            Account security
          </p>

          <h1 className="mt-2 text-[28px] font-light tracking-tight text-white">
            {heading}
          </h1>

          <p className="mt-3 text-sm leading-6 text-zinc-400">
            {description}
          </p>

          {children}

          <div className="mt-6 text-center text-sm">
            <Link to="/login" className={linkClass}>
              Back to sign in
            </Link>
          </div>
        </div>
      </section>
    </main>
  )
}

function ErrorNotice({ message }: { message: string }) {
  return message ? (
    <p
      role="alert"
      className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-200"
    >
      {message}
    </p>
  ) : null
}

export function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const inFlight = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (inFlight.current) return

    setError('')

    const normalized = email.trim().toLowerCase()
    const validation = validateEmail(normalized)

    if (!validation.valid) {
      setError(validation.message)
      return
    }

    inFlight.current = true
    setLoading(true)

    try {
      const outcome = await requestPasswordReset(normalized)

      if (outcome === 'success') {
        setSubmitted(true)
        setEmail('')
      } else if (outcome === 'throttled') {
        setError('Too many requests. Please try again later.')
      } else {
        setError('Unable to request a reset link. Please try again later.')
      }
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }

  return (
    <RecoveryLayout
      heading={submitted ? 'Check your email' : 'Forgot your password?'}
      description={
        submitted
          ? 'Check your inbox and spam folder for further instructions.'
          : 'Enter your email address to request a secure password reset link.'
      }
    >
      {submitted ? (
        <div className="mt-6 space-y-5">
          <p
            role="status"
            className="rounded-xl bg-teal-400/10 p-4 text-sm leading-6 text-teal-200"
          >
            {GENERIC_SUCCESS}
          </p>

          <p className="text-xs leading-5 text-zinc-400">
            Reset links expire after 15 minutes.
            Allow a few minutes for delivery before requesting another link.
          </p>

          <button
            type="button"
            className={buttonClass}
            onClick={() => setSubmitted(false)}
          >
            Request another link
          </button>
        </div>
      ) : (
        <form
          noValidate
          onSubmit={submit}
          className="mt-7 space-y-5"
        >
          <div>
            <label
              htmlFor="recovery-email"
              className="mb-2 block text-sm font-medium"
            >
              Email address
            </label>

            <input
              id="recovery-email"
              type="email"
              name="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              required
              disabled={loading}
              value={email}
              onChange={event => {
                setEmail(event.target.value)
                setError('')
              }}
              placeholder="you@company.com"
              className={inputClass}
            />
          </div>

          <ErrorNotice message={error} />

          <button
            type="submit"
            disabled={loading}
            aria-busy={loading}
            className={buttonClass}
          >
            {loading ? 'Requesting link…' : 'Send reset link'}
          </button>
        </form>
      )}
    </RecoveryLayout>
  )
}

export function ResetPassword() {
  const location = useLocation()
  const navigate = useNavigate()
  const { logout, isInitializing } = useAuth()

  const [token, setToken] = useState(
    () => readResetToken(location.hash),
  )

  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const inFlight = useRef(false)

  const [previousHash, setPreviousHash] = useState(location.hash)

  // Adjust local form state only when the incoming link changes.
  // Removing the URL fragment must not discard the in-memory token.
  if (previousHash !== location.hash) {
    setPreviousHash(location.hash)

    if (location.hash) {
      setToken(readResetToken(location.hash))
      setPassword('')
      setConfirmation('')
      setError('')
    }
  }

  useEffect(() => {
    if (location.hash || location.search) {
      navigate('/reset-password', { replace: true })
    }
  }, [location.hash, location.search, navigate])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (!token || inFlight.current || isInitializing) return

    setError('')

    const validation = validatePassword(password)

    if (!validation.valid) {
      setError(validation.message)
      return
    }

    if (password !== confirmation) {
      setError('Passwords do not match.')
      return
    }

    inFlight.current = true
    setLoading(true)

    try {
      const outcome = await resetPassword(token, password)

      if (outcome === 'success') {
        setToken('')
        setPassword('')
        setConfirmation('')

        // The backend has already revoked the recovered account's
        // sessions. Clear this browser's existing session as well.
        try {
          await logout()
        } catch {
          // Existing logout clears local authentication first.
        }

        navigate('/login', {
          replace: true,
          state: {
            message: 'Password reset successfully. Sign in with your new password.',
          },
        })
        return
      }

      if (outcome === 'invalid') {
        setToken('')
        setPassword('')
        setConfirmation('')
      } else if (outcome === 'throttled') {
        setError('Too many requests. Please try again later.')
      } else {
        setError('Unable to reset your password. Please try again.')
      }
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }

  return (
    <RecoveryLayout
      heading={token ? 'Reset your password' : 'Invalid or expired link'}
      description={
        token
          ? 'Choose a new password to secure your TaskForge account.'
          : 'Request a new password reset link to continue.'
      }
    >
      {!token ? (
        <Link
          to="/forgot-password"
          className="mt-7 block cursor-pointer rounded-xl bg-white px-6 py-3 text-center text-sm font-medium text-zinc-900 hover:bg-zinc-200"
        >
          Request a new reset link
        </Link>
      ) : (
        <form
          noValidate
          onSubmit={submit}
          className="mt-7 space-y-5"
        >
          <div>
            <label
              htmlFor="new-password"
              className="mb-2 block text-sm font-medium"
            >
              New password
            </label>

            <PasswordInput
              id="new-password"
              autoComplete="new-password"
              maxLength={72}
              required
              disabled={loading}
              value={password}
              onChange={event => {
                setPassword(event.target.value)
                setError('')
              }}
              className={inputClass}
              aria-describedby="password-requirements"
            />

            <p
              id="password-requirements"
              className="mt-2 text-xs leading-5 text-zinc-400"
            >
              At least 8 characters, with a maximum of 72 UTF-8 bytes.
            </p>
          </div>

          <div>
            <label
              htmlFor="confirm-password"
              className="mb-2 block text-sm font-medium"
            >
              Confirm password
            </label>

            <PasswordInput
              id="confirm-password"
              autoComplete="new-password"
              maxLength={72}
              required
              disabled={loading}
              value={confirmation}
              onChange={event => {
                setConfirmation(event.target.value)
                setError('')
              }}
              className={inputClass}
            />
          </div>

          <ErrorNotice message={error} />

          <button
            type="submit"
            disabled={loading || isInitializing}
            aria-busy={loading}
            className={buttonClass}
          >
            {loading ? 'Resetting password…' : 'Reset password'}
          </button>
        </form>
      )}
    </RecoveryLayout>
  )
}
