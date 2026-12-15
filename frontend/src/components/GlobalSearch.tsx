import { isMobileViewport, isNativeBackdrop } from '../lib/mobile-dismiss'
import type { SearchTarget } from '../lib/search-target'
import { gql } from '@apollo/client'
import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { useApolloClient } from '@apollo/client/react'
import { useEffect, useRef, useState } from 'react'
import { MY_ORGANIZATIONS } from '../pages/tasks.graphql'
import { getSessionVersion } from '../lib/auth-tokens'
import './GlobalSearch.css'

type Organization = {
  id: string
  name: string
  slug: string
}

type SearchHit = {
  id: string
  label: string
  projectId: string | null
}

type SearchPage = {
  items: SearchHit[]
  hasMore: boolean
}

type SearchResult = {
  organizationId: string
  projects: SearchPage
  tasks: SearchPage
  members: SearchPage
}

type Response = {
  key: string
  data?: SearchResult
  error?: string
}

const GLOBAL_SEARCH = gql`
  query GlobalSearch($input: GlobalSearchInput!) {
    globalSearch(input: $input) {
      organizationId
      projects {
        items { id label projectId }
        hasMore
      }
      tasks {
        items { id label projectId }
        hasMore
      }
      members {
        items { id label projectId }
        hasMore
      }
    }
  }
`

const categories = [
  { key: 'projects', label: 'Projects' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'members', label: 'Team members' },
] as const

export default function GlobalSearch({
  userId,
  onClose,
  onSelect,
}: {
  userId: string
  onClose: () => void
  onSelect: (target: SearchTarget) => void
}) {
  const client = useApolloClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)

  const [organizations, setOrganizations] =
    useState<Organization[] | null>(null)

  const [organizationError, setOrganizationError] = useState(false)
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [response, setResponse] = useState<Response | null>(null)

  const sessionVersion = getSessionVersion()

  const organizationId = organizations?.some(
    organization => organization.id === selected,
  ) ? selected : organizations?.[0]?.id ?? ''

  const term = query.trim()

  const valid = term.length >= 2 &&
    term.length <= 100 &&
    !/[\p{Cc}\p{Cf}]/u.test(query)

  const requestKey = JSON.stringify([
    userId,
    sessionVersion,
    organizationId,
    term,
    offset,
  ])

  const current = response?.key === requestKey
    ? response
    : null

  useEffect(() => {
    const element = dialog.current
    const previousFocus = document.activeElement

    if (!element) return

    element.showModal()
    searchInput.current?.focus()

    return () => {
      if (element.open) element.close()

      if (previousFocus instanceof HTMLElement) {
        previousFocus.focus()
      }
    }
  }, [])

  useEffect(() => {
    let active = true

    void client.query<{ myOrganizations: Organization[] }>({
      query: MY_ORGANIZATIONS,
      fetchPolicy: 'no-cache',
      context: { queryDeduplication: false },
    }).then(result => {
      if (!active || sessionVersion !== getSessionVersion()) return

      if (!result.data?.myOrganizations) {
        setOrganizationError(true)
        return
      }

      setOrganizations(result.data.myOrganizations)
    }).catch(() => {
      if (active && sessionVersion === getSessionVersion()) {
        setOrganizationError(true)
      }
    })

    return () => {
      active = false
    }
  }, [client, userId, sessionVersion])

  useEffect(() => {
    if (!valid || !organizationId || organizationError) return

    let active = true

    const timer = window.setTimeout(() => {
      void client.query<{ globalSearch: SearchResult }>({
        query: GLOBAL_SEARCH,
        variables: {
          input: {
            organizationId,
            search: term,
            limit: 10,
            offset,
          },
        },
        fetchPolicy: 'no-cache',
        context: { queryDeduplication: false },
      }).then(result => {
        if (
          !active ||
          sessionVersion !== getSessionVersion()
        ) return

        const data = result.data?.globalSearch

        if (!data || data.organizationId !== organizationId) {
          setResponse({
            key: requestKey,
            error: 'Unable to complete search.',
          })
          return
        }

        setResponse({ key: requestKey, data })
      }).catch(error => {
        if (
          !active ||
          sessionVersion !== getSessionVersion()
        ) return

        const throttled =
          CombinedGraphQLErrors.is(error) &&
          error.errors.some(item =>
            item.extensions?.code === 'TOO_MANY_REQUESTS',
          )

        setResponse({
          key: requestKey,
          error: throttled
            ? 'Too many searches. Please try again later.'
            : 'Unable to complete search. Please try again.',
        })
      })
    }, 600)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [
    client,
    valid,
    organizationId,
    term,
    requestKey,
    sessionVersion,
    offset,
    organizationError,
  ])

  return (
    <dialog
      ref={dialog}
      className="global-search-dialog" data-tf-mobile-native="true"
      onPointerDown={event => {
        if (isMobileViewport() && isNativeBackdrop(event)) onClose()
      }}
      aria-labelledby="global-search-title"
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="global-search-header">
        <h2 id="global-search-title">Search workspace</h2>

        <button data-tf-mobile-close-icon="true" data-tf-close-icon="true" data-tf-close="true"
          type="button"
          className="global-search-close"
          aria-label="Close search"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div className="global-search-controls">
        <label htmlFor="global-search-organization">
          Organization
        </label>

        <select
          id="global-search-organization"
          value={organizationId}
          disabled={!organizations?.length || organizationError}
          onChange={event => {
            setSelected(event.target.value)
            setOffset(0)
            setResponse(null)
          }}
        >
          {!organizations?.length && (
            <option value="">No organization available</option>
          )}

          {organizations?.map(organization => (
            <option key={organization.id} value={organization.id}>
              {organization.name}
            </option>
          ))}
        </select>

        <label htmlFor="global-search-input">
          Search projects, tasks and team members
        </label>

        <input
          ref={searchInput}
          id="global-search-input"
          type="search"
          maxLength={100}
          autoComplete="off"
          placeholder="Search your workspace..."
          value={query}
          onChange={event => {
            const next = event.target.value

            if (next.trim() !== term) {
              setOffset(0)
              setResponse(null)
            }

            setQuery(next)
          }}
        />
      </div>

      <div
        className="global-search-results"
        aria-busy={Boolean(valid && organizationId && !current)}
      >
        {organizationError ? (
          <p role="alert">Unable to load your organizations.</p>
        ) : !organizations ? (
          <p role="status">Loading organizations…</p>
        ) : !organizations.length ? (
          <p>Join an organization to search its workspace.</p>
        ) : !valid ? (
          <p>Enter 2–100 valid characters to search.</p>
        ) : !current ? (
          <p role="status">Searching…</p>
        ) : current.error ? (
          <p role="alert">{current.error}</p>
        ) : current.data ? (
          categories.map(category => {
            const page = current.data![category.key]

            return (
              <section
                key={category.key}
                aria-label={category.label}
                className="global-search-category"
              >
                <h3>{category.label}</h3>

                {!page.items.length ? (
                  <p className="global-search-empty">
                    No matching {category.label.toLowerCase()}
                  </p>
                ) : (
                  <ul>
                    {page.items.map(item => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="global-search-hit"
                          disabled={category.key === 'tasks' && !item.projectId}
                          onClick={() => {
                            if (
                              sessionVersion !== getSessionVersion() ||
                              current.data?.organizationId !== organizationId
                            ) return

                            onSelect({
                              kind: category.key,
                              organizationId,
                              id: item.id,
                              projectId: item.projectId ?? undefined,
                            })
                          }}
                        >
                        <span
                          aria-hidden="true"
                          className="global-search-result-icon"
                        >
                          {category.label.charAt(0)}
                        </span>

                        <span>{item.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {page.hasMore && (
                  <p className="global-search-empty">
                    More matching results available.
                  </p>
                )}
              </section>
            )
          })
        ) : null}
      </div>

      {valid && !organizationError && current?.data && (
        <div
          className="global-search-pagination"
          aria-label="Search result pagination"
        >
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => {
              setResponse(null)
              setOffset(value => Math.max(0, value - 10))
            }}
          >
            Previous
          </button>

          <span>Page {Math.floor(offset / 10) + 1}</span>

          <button
            type="button"
            disabled={
              offset >= 1000 ||
              !categories.some(
                category => current.data?.[category.key].hasMore,
              )
            }
            onClick={() => {
              setResponse(null)
              setOffset(value => Math.min(1000, value + 10))
            }}
          >
            Next
          </button>
        </div>
      )}

      <footer className="global-search-footer">
        <kbd>Esc</kbd> Close search
      </footer>
    </dialog>
  )
}
