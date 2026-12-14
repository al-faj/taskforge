import { useState } from 'react'
import { useQuery } from '@apollo/client/react'
import {
  GITHUB_PROJECT_ANALYTICS,
  type GitHubAnalyticsData,
  type GitHubAnalyticsVariables,
} from './github.graphql'

type Props = {
  organizationId: string
  projectId: string
}

const buttonClass =
  'cursor-pointer rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-300 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40'

export default function GitHubAnalyticsPanel({
  organizationId,
  projectId,
}: Props) {
  const [history, setHistory] = useState<Array<string | null>>([null])
  const after = history.at(-1) ?? null

  const { data, loading, error, refetch } = useQuery<
    GitHubAnalyticsData,
    GitHubAnalyticsVariables
  >(GITHUB_PROJECT_ANALYTICS, {
    variables: { organizationId, projectId, after },
    fetchPolicy: 'no-cache',
    notifyOnNetworkStatusChange: true,
    pollInterval: 60_000,
  })

  const page = data?.githubProjectAnalytics

  return (
    <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-medium text-white">
            GitHub activity
          </h3>
          <p className="mt-1 text-xs text-zinc-400">
            Commit and pull request evidence linked to tasks.
          </p>
        </div>

        <button
          type="button"
          className={buttonClass}
          disabled={loading}
          onClick={() => void refetch().catch(() => undefined)}
        >
          Refresh
        </button>
      </div>

      {loading ? (
        <p role="status" className="mt-5 text-sm text-zinc-400">
          Loading GitHub activity…
        </p>
      ) : error || !page ? (
        <p role="alert" className="mt-5 text-sm text-rose-400">
          Could not load GitHub activity.
        </p>
      ) : page.availability === 'DISABLED' ? (
        <p className="mt-5 text-sm text-zinc-400">
          GitHub tracking is currently disabled.
        </p>
      ) : page.availability === 'NOT_LINKED' ? (
        <p className="mt-5 text-sm text-zinc-400">
          No GitHub repositories are linked to this project.
        </p>
      ) : page.availability === 'UNAVAILABLE' ? (
        <p role="status" className="mt-5 text-sm text-amber-400">
          Repository verification is unavailable. Activity counts are hidden.
        </p>
      ) : page.availability === 'AVAILABLE' ||
         page.availability === 'PARTIAL' ? (
        <>
          {page.availability === 'PARTIAL' && (
            <p role="status" className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-amber-400">
              Some repositories are unavailable. Counts include verified repositories only.
            </p>
          )}

          <p className="mt-4 text-xs text-teal-400">
            {page.verifiedRepositories} of {page.linkedRepositories} repositories verified
          </p>

          {page.items.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-400">
              No tasks on this page.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-xs">
                <thead className="border-b border-white/10 text-zinc-400">
                  <tr>
                    <th className="p-2">Task reference</th>
                    <th className="p-2">Commits</th>
                    <th className="p-2">Open PRs</th>
                    <th className="p-2">Draft PRs</th>
                    <th className="p-2">Closed PRs</th>
                    <th className="p-2">Merged PRs</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-white/5">
                  {page.items.map((task) => (
                    <tr key={task.taskId}>
                      <td className="p-2 font-mono text-zinc-300">
                        <span title={task.taskId}>
                          {task.taskId.slice(0, 8)}
                        </span>
                      </td>
                      <td className="p-2 tabular-nums text-white">
                        {task.commits}
                      </td>
                      <td className="p-2 tabular-nums text-teal-400">
                        {task.openPullRequests}
                      </td>
                      <td className="p-2 tabular-nums">
                        {task.draftPullRequests}
                      </td>
                      <td className="p-2 tabular-nums">
                        {task.closedPullRequests}
                      </td>
                      <td className="p-2 tabular-nums text-emerald-400">
                        {task.mergedPullRequests}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              className={buttonClass}
              disabled={history.length <= 1}
              onClick={() => setHistory((previous) => previous.slice(0, -1))}
            >
              Previous page
            </button>

            <span className="text-xs text-zinc-500">
              Page {history.length}
            </span>

            <button
              type="button"
              className={buttonClass}
              disabled={
                !page.hasMore ||
                !page.nextCursor ||
                history.includes(page.nextCursor)
              }
              onClick={() => {
                const cursor = page.nextCursor

                if (cursor) {
                  setHistory((previous) =>
                    previous.includes(cursor)
                      ? previous
                      : [...previous, cursor],
                  )
                }
              }}
            >
              Next page
            </button>
          </div>

          <p className="mt-4 text-xs leading-relaxed text-zinc-500">
            Recorded activity is not a measure of employee productivity
            or task completion. Historical activity may be incomplete.
          </p>
        </>
      ) : (
        <p role="alert" className="mt-5 text-sm text-amber-400">
          GitHub activity status is unavailable.
        </p>
      )}
    </section>
  )
}
