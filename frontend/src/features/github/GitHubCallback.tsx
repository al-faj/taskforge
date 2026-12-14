import { useLayoutEffect, useRef, useState } from 'react'
import { useApolloClient } from '@apollo/client/react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth/useAuth'
import { getSessionVersion } from '../../lib/auth-tokens'
import {
  COMPLETE_GITHUB_CONNECTION,
  PREPARE_GITHUB_AUTHORIZATION,
} from './github-connections.graphql'
import {
  clearAttempt,
  GITHUB_CALLBACK_PATH,
  parseGitHubCallback,
  readAttempt,
  saveAttempt,
  validateGitHubUrl,
} from './github-oauth'

export default function GitHubCallback() {
  const client = useApolloClient()
  const { user, isInitializing, isAuthenticated } = useAuth()
  const lock = useRef(false)
  const active = useRef(false)
  const [search] = useState(() => window.location.search)
  const [status, setStatus] = useState<
    'ready' | 'working' | 'success' | 'failed'
  >('ready')

  useLayoutEffect(() => {
    active.current = true

    // Never carry OAuth query parameters into login redirects.
    window.history.replaceState(
      window.history.state,
      '',
      GITHUB_CALLBACK_PATH,
    )

    return () => { active.current = false }
  }, [])

  async function complete() {
    if (
      lock.current ||
      status !== 'ready' ||
      !user ||
      !isAuthenticated
    ) return

    lock.current = true
    const version = getSessionVersion()
    const valid = () =>
      active.current && version === getSessionVersion()

    setStatus('working')

    try {
      const callback = parseGitHubCallback(search)
      const attempt = readAttempt(user.id, callback.state)

      if (callback.installationId !== null) {
        if (attempt.installationId !== undefined) {
          throw new Error('Unexpected installation callback')
        }

        const result = await client.mutate<{
          prepareGitHubAuthorization: {
            authorizationUrl: string
            expiresAt: string
          }
        }>({
          mutation: PREPARE_GITHUB_AUTHORIZATION,
          variables: {
            input: {
              organizationId: attempt.organizationId,
              state: callback.state,
              installationId: callback.installationId,
            },
          },
          fetchPolicy: 'no-cache',
        })

        if (!valid()) return

        const next = result.data?.prepareGitHubAuthorization

        if (!next) throw new Error('Authorization unavailable')

        const url = validateGitHubUrl(
          next.authorizationUrl,
          'authorize',
        )

        const expectedCallback =
          window.location.origin + GITHUB_CALLBACK_PATH

        if (
          url.searchParams.get('state') !== attempt.state ||
          url.searchParams.get('redirect_uri') !== expectedCallback ||
          url.searchParams.get('code_challenge_method') !== 'S256'
        ) {
          throw new Error('Invalid authorization redirect')
        }

        saveAttempt({
          ...attempt,
          installationId: callback.installationId,
          expiresAt: Math.min(
            attempt.expiresAt,
            Date.parse(next.expiresAt),
          ),
        })

        window.location.assign(url.toString())
      } else {
        if (!attempt.installationId || !callback.code) {
          throw new Error('Invalid authorization stage')
        }

        // Do not permit accidental OAuth code replay.
        clearAttempt()

        const result = await client.mutate<{
          completeGitHubConnection: {
            id: string
            organizationId: string
            status: string
          }
        }>({
          mutation: COMPLETE_GITHUB_CONNECTION,
          variables: {
            input: {
              organizationId: attempt.organizationId,
              installationId: attempt.installationId,
              state: attempt.state,
              code: callback.code,
            },
          },
          fetchPolicy: 'no-cache',
        })

        if (!valid()) return

        const connection = result.data?.completeGitHubConnection

        if (
          connection?.status !== 'ACTIVE' ||
          connection.organizationId !== attempt.organizationId
        ) {
          throw new Error('Connection not verified')
        }

        setStatus('success')
      }
    } catch {
      if (valid()) {
        clearAttempt()
        setStatus('failed')
      }
    }
  }

  const enabled =
    import.meta.env.VITE_GITHUB_INTEGRATION_ENABLED === 'true'

  return (
    <main className="grid min-h-screen place-items-center bg-[#080d18] p-5 text-zinc-300">
      <section className="w-full max-w-md rounded-2xl border border-white/10 bg-white/[0.03] p-7">
        <h1 className="text-xl font-medium text-white">
          GitHub connection
        </h1>

        {!enabled ? (
          <p className="mt-4 text-sm">GitHub integration is disabled.</p>
        ) : isInitializing ? (
          <p role="status" className="mt-4 text-sm">
            Checking your session…
          </p>
        ) : !isAuthenticated || !user ? (
          <p className="mt-4 text-sm">
            Your session is unavailable. Sign in and restart the connection.
          </p>
        ) : status === 'success' ? (
          <p role="status" className="mt-4 text-sm text-emerald-400">
            GitHub connected successfully.
          </p>
        ) : status === 'failed' ? (
          <p role="alert" className="mt-4 text-sm text-rose-400">
            Connection could not be verified. Restart from Projects.
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm">
              Continue to verify your GitHub connection.
            </p>
            <button
              type="button"
              disabled={status === 'working'}
              onClick={() => void complete()}
              className="mt-5 cursor-pointer rounded-xl bg-teal-500 px-5 py-3 text-sm font-medium text-black disabled:cursor-not-allowed disabled:opacity-50"
            >
              {status === 'working' ? 'Verifying…' : 'Continue'}
            </button>
          </>
        )}

        <Link
          to={isAuthenticated ? '/projects' : '/login'}
          className="mt-6 block cursor-pointer text-sm text-teal-400 hover:text-teal-300"
        >
          {isAuthenticated ? 'Return to Projects' : 'Sign in'}
        </Link>
      </section>
    </main>
  )
}
