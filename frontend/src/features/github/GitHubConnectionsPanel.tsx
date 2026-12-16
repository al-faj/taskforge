import { useEffect, useRef, useState } from 'react'
import { useApolloClient, useQuery } from '@apollo/client/react'
import { getSessionVersion } from '../../lib/auth-tokens'
import {
  BEGIN_GITHUB_CONNECTION,
  PREPARE_GITHUB_AUTHORIZATION,
  BEGIN_GITHUB_RECONNECT,
  DISCONNECT_GITHUB_CONNECTION,
  GITHUB_CONNECTIONS,
  LINK_GITHUB_REPOSITORY,
  UNLINK_GITHUB_REPOSITORY,
  type GitHubConnection,
} from './github-connections.graphql'
import { GITHUB_CALLBACK_PATH, saveAttempt, validateGitHubUrl } from './github-oauth'

const button =
  'cursor-pointer rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40'

interface Props {
  userId: string
  organizationId: string
  projectId: string
}

export default function GitHubConnectionsPanel({
  userId,
  organizationId,
  projectId,
}: Props) {
  const client = useApolloClient()
  const active = useRef(false)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const { data, loading, error, refetch } = useQuery<
    { githubConnections: GitHubConnection[] },
    { organizationId: string }
  >(GITHUB_CONNECTIONS, {
    variables: { organizationId },
    fetchPolicy: 'no-cache',
    notifyOnNetworkStatusChange: true,
  })

  async function run(action: (valid: () => boolean) => Promise<void>) {
    if (lock.current) return

    lock.current = true
    const version = getSessionVersion()
    const valid = () =>
      active.current && version === getSessionVersion()

    setBusy(true)
    setFailed(false)

    try {
      await action(valid)
    } catch {
      if (valid()) setFailed(true)
    } finally {
      lock.current = false
      if (valid()) setBusy(false)
    }
  }

  function connect() {
    void run(async (valid) => {
      const result = await client.mutate<{
        beginGitHubConnection: {
          installationUrl: string
          expiresAt: string
        }
      }>({
        mutation: BEGIN_GITHUB_CONNECTION,
        variables: { organizationId },
        fetchPolicy: 'no-cache',
      })

      const start = result.data?.beginGitHubConnection

      if (!start || !valid()) return

      const url = validateGitHubUrl(start.installationUrl, 'install')

      saveAttempt({
        userId,
        organizationId,
        state: url.searchParams.get('state')!,
        expiresAt: Date.parse(start.expiresAt),
      })

      window.location.assign(url.toString())
    })
  }

  function connectExisting() {
    const installationId = window.prompt(
      'Enter your existing GitHub App installation ID.',
    )?.trim()

    if (!installationId) return

    if (!/^[1-9]\\d{0,19}$/.test(installationId)) {
      setFailed(true)
      return
    }

    void run(async (valid) => {
      const result = await client.mutate<{
        beginGitHubConnection: {
          installationUrl: string
          expiresAt: string
        }
      }>({
        mutation: BEGIN_GITHUB_CONNECTION,
        variables: { organizationId },
        fetchPolicy: 'no-cache',
      })

      const start = result.data?.beginGitHubConnection
      if (!start || !valid()) return

      const installUrl = validateGitHubUrl(
        start.installationUrl,
        'install',
      )
      const state = installUrl.searchParams.get('state')!

      const prepared = await client.mutate<{
        prepareGitHubAuthorization: {
          authorizationUrl: string
          expiresAt: string
        }
      }>({
        mutation: PREPARE_GITHUB_AUTHORIZATION,
        variables: {
          input: { organizationId, installationId, state },
        },
        fetchPolicy: 'no-cache',
      })

      if (!valid()) return

      const next = prepared.data?.prepareGitHubAuthorization
      if (!next) throw new Error('Authorization unavailable')

      const url = validateGitHubUrl(
        next.authorizationUrl,
        'authorize',
      )

      if (
        url.searchParams.get('state') !== state ||
        url.searchParams.get('redirect_uri') !==
          window.location.origin + GITHUB_CALLBACK_PATH ||
        url.searchParams.get('code_challenge_method') !== 'S256'
      ) {
        throw new Error('Invalid authorization redirect')
      }

      saveAttempt({
        userId,
        organizationId,
        installationId,
        state,
        expiresAt: Math.min(
          Date.parse(start.expiresAt),
          Date.parse(next.expiresAt),
        ),
      })

      window.location.assign(url.toString())
    })
  }

  function reconnect(connectionId: string) {
    void run(async (valid) => {
      const result = await client.mutate<{
        beginGitHubReconnect: {
          authorizationUrl: string
          expiresAt: string
          installationId: string
        }
      }>({
        mutation: BEGIN_GITHUB_RECONNECT,
        variables: { organizationId, connectionId },
        fetchPolicy: 'no-cache',
      })

      if (!valid()) return

      const start = result.data?.beginGitHubReconnect

      if (!start) throw new Error('Reconnect unavailable')

      const url = validateGitHubUrl(start.authorizationUrl, 'authorize')

      if (
        url.searchParams.get('redirect_uri') !==
          window.location.origin + GITHUB_CALLBACK_PATH ||
        url.searchParams.get('code_challenge_method') !== 'S256'
      ) {
        throw new Error('Invalid reconnect redirect')
      }

      saveAttempt({
        userId,
        organizationId,
        installationId: start.installationId,
        state: url.searchParams.get('state')!,
        expiresAt: Date.parse(start.expiresAt),
      })

      window.location.assign(url.toString())
    })
  }

  function changeRepository(repositoryId: string, linked: boolean) {
    void run(async (valid) => {
      await client.mutate({
        mutation: linked
          ? UNLINK_GITHUB_REPOSITORY
          : LINK_GITHUB_REPOSITORY,
        variables: {
          input: { organizationId, projectId, repositoryId },
        },
        fetchPolicy: 'no-cache',
      })

      if (valid()) {
        await Promise.all([
          refetch(),
          client.refetchQueries({
            include: ['GitHubProjectAnalytics'],
            onQueryUpdated: (query) => {
              if (
                !valid() ||
                query.variables.organizationId !== organizationId ||
                query.variables.projectId !== projectId
              ) {
                return false
              }

              return query.refetch()
            },
          }),
        ])
      }
    })
  }

  function disconnect(connectionId: string) {
    if (!window.confirm(
      'Disconnect GitHub from this entire workspace? All associated project links will be removed.',
    )) return

    void run(async (valid) => {
      await client.mutate({
        mutation: DISCONNECT_GITHUB_CONNECTION,
        variables: { organizationId, connectionId },
        fetchPolicy: 'no-cache',
      })

      if (valid()) {
        await Promise.all([
          refetch(),
          client.refetchQueries({
            include: ['GitHubProjectAnalytics'],
            onQueryUpdated: (query) => {
              if (
                !valid() ||
                query.variables.organizationId !== organizationId ||
                query.variables.projectId !== projectId
              ) {
                return false
              }

              return query.refetch()
            },
          }),
        ])
      }
    })
  }

  const connections = !loading && !error
    ? (data?.githubConnections ?? []).filter(
        (connection) => connection.organizationId === organizationId,
      )
    : []

  return (
    <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-medium text-white">
            GitHub integration
          </h3>
          <p className="mt-1 text-xs text-zinc-400">
            Connect repositories using read-only permissions.
          </p>
        </div>

        <button
          type="button"
          className={button}
          disabled={busy || loading || Boolean(error)}
          onClick={connect}
        >
          Connect GitHub
        </button>

        <button
          type="button"
          className={button}
          disabled={busy || loading || Boolean(error)}
          onClick={connectExisting}
        >
          Use existing installation
        </button>
      </div>

      {failed && (
        <p role="alert" className="mt-4 text-sm text-rose-400">
          GitHub operation failed. Refresh and try again.
        </p>
      )}

      {loading ? (
        <p role="status" className="mt-4 text-sm text-zinc-400">
          Loading GitHub connections…
        </p>
      ) : error ? (
        <div className="mt-4">
          <p role="alert" className="text-sm text-rose-400">
            GitHub connections are unavailable.
          </p>
          <button
            type="button"
            className={`${button} mt-3`}
            onClick={() => void refetch().catch(() => undefined)}
          >
            Retry
          </button>
        </div>
      ) : connections.length === 0 ? (
        <p className="mt-4 text-sm text-zinc-400">
          No GitHub accounts connected.
        </p>
      ) : connections.map((connection) => (
        <article
          key={connection.id}
          className="mt-4 rounded-xl border border-white/10 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="break-all text-sm font-medium text-white">
                {connection.accountLogin}
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                {connection.status === 'ACTIVE'
                  ? 'Connected'
                  : 'Disconnected'}
              </p>
            </div>

            {connection.status === 'DISCONNECTED' && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => reconnect(connection.id)}
              >
                Reconnect
              </button>
            )}

            {connection.status === 'ACTIVE' && (
              <button
                type="button"
                className={`${button} text-rose-400`}
                disabled={busy}
                onClick={() => disconnect(connection.id)}
              >
                Disconnect
              </button>
            )}
          </div>

          {connection.status === 'ACTIVE' &&
            connection.repositories.map((repository) => {
              const linked = repository.projectIds.includes(projectId)

              return (
                <div
                  key={repository.id}
                  className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-3"
                >
                  <div className="min-w-0">
                    <p className="break-all text-xs text-zinc-200">
                      {repository.ownerLogin}/{repository.name}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {repository.isPrivate ? 'Private' : 'Public'}
                      {' · '}{repository.status}
                      {repository.isArchived ? ' · Archived' : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    className={button}
                    disabled={
                      busy ||
                      (!linked && (
                        repository.status !== 'ACTIVE' ||
                        repository.isArchived
                      ))
                    }
                    onClick={() => changeRepository(repository.id, linked)}
                  >
                    {linked ? 'Unlink repository' : 'Link repository'}
                  </button>
                </div>
              )
            })}
        </article>
      ))}
    </section>
  )
}
