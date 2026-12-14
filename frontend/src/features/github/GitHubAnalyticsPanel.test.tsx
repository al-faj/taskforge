import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import GitHubAnalyticsPanel from './GitHubAnalyticsPanel'
import {
  GITHUB_PROJECT_ANALYTICS,
  type GitHubProjectAnalyticsPage,
} from './github.graphql'

const organizationId = 'organization-1'
const projectId = 'project-1'

const row = {
  taskId: '12345678-1234-4234-8234-123456789012',
  commits: 7,
  openPullRequests: 2,
  draftPullRequests: 0,
  closedPullRequests: 1,
  mergedPullRequests: 3,
}

const base: GitHubProjectAnalyticsPage = {
  availability: 'AVAILABLE',
  linkedRepositories: 1,
  verifiedRepositories: 1,
  items: [row],
  hasMore: false,
  nextCursor: null,
}

function response(
  page: GitHubProjectAnalyticsPage,
  after: string | null = null,
) {
  return {
    request: {
      query: GITHUB_PROJECT_ANALYTICS,
      variables: { organizationId, projectId, after },
    },
    result: {
      data: { githubProjectAnalytics: page },
    },
  }
}

afterEach(cleanup)

describe('GitHubAnalyticsPanel', () => {
  it('renders contribution counts', async () => {
    render(
      <MockedProvider mocks={[response(base)]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    const table = await screen.findByRole('table')

    expect(within(table).getByText('7')).toBeTruthy()
    expect(within(table).getByText('3')).toBeTruthy()
    expect(screen.getByText('1 of 1 repositories verified')).toBeTruthy()
  })

  it('hides counts when verification is unavailable', async () => {
    render(
      <MockedProvider mocks={[response({
        ...base,
        availability: 'UNAVAILABLE',
        verifiedRepositories: 0,
      })]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    expect(await screen.findByText(/Activity counts are hidden/))
      .toBeTruthy()

    expect(screen.queryByRole('table')).toBeNull()
  })

  it('identifies partial activity', async () => {
    render(
      <MockedProvider mocks={[response({
        ...base,
        availability: 'PARTIAL',
        linkedRepositories: 2,
      })]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    expect(await screen.findByText(/Counts include verified repositories only/))
      .toBeTruthy()

    expect(screen.getByText('1 of 2 repositories verified')).toBeTruthy()
  })

  it.each([
    ['DISABLED', /GitHub tracking is currently disabled/],
    ['NOT_LINKED', /No GitHub repositories are linked/],
  ] as const)('renders %s separately', async (availability, message) => {
    render(
      <MockedProvider mocks={[response({
        ...base,
        availability,
        items: [],
      })]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('loads the next page without displaying previous rows', async () => {
    const next = {
      ...base,
      items: [{
        ...row,
        taskId: '87654321-1234-4234-8234-123456789012',
        commits: 9,
      }],
    }

    render(
      <MockedProvider mocks={[
        response({
          ...base,
          hasMore: true,
          nextCursor: row.taskId,
        }),
        response(next, row.taskId),
      ]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    fireEvent.click(
      await screen.findByRole('button', { name: 'Next page' }),
    )

    expect(await screen.findByText('87654321')).toBeTruthy()
    expect(screen.queryByText('12345678')).toBeNull()
    expect(screen.getByText('Page 2')).toBeTruthy()
  })

  it('does not expose raw API errors', async () => {
    render(
      <MockedProvider mocks={[{
        request: {
          query: GITHUB_PROJECT_ANALYTICS,
          variables: { organizationId, projectId, after: null },
        },
        error: new Error('synthetic-sensitive-error'),
      }]}>
        <GitHubAnalyticsPanel {...{ organizationId, projectId }} />
      </MockedProvider>,
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('synthetic-sensitive-error')).toBeNull()
  })
})
