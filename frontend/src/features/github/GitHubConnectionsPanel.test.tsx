import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import GitHubConnectionsPanel from './GitHubConnectionsPanel'
import {
  LINK_GITHUB_REPOSITORY,
  UNLINK_GITHUB_REPOSITORY,
  DISCONNECT_GITHUB_CONNECTION,
} from './github-connections.graphql'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
  refetch: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: mocks.query,
  useApolloClient: () => ({ mutate: mocks.mutate }),
}))

vi.mock('../../lib/auth-tokens', () => ({
  getSessionVersion: () => 1,
}))

const props = {
  userId: 'user-1',
  organizationId: 'tenant-1',
  projectId: 'project-1',
}

function setup(
  linked = false,
  status = 'ACTIVE',
  organizationId = props.organizationId,
) {
  mocks.query.mockReturnValue({
    loading: false,
    error: undefined,
    refetch: mocks.refetch,
    data: {
      githubConnections: [{
        id: 'connection-1',
        organizationId,
        accountLogin: 'synthetic-account',
        status: 'ACTIVE',
        repositories: [{
          id: 'repository-1',
          ownerLogin: 'synthetic-account',
          name: 'demo-repository',
          isPrivate: true,
          isArchived: false,
          status,
          projectIds: linked ? [props.projectId] : [],
        }],
      }],
    },
  })

  render(<GitHubConnectionsPanel {...props} />)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.mutate.mockResolvedValue({ data: {} })
  mocks.refetch.mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('GitHub repository management', () => {
  it('links repositories using the current project scope', async () => {
    setup()

    fireEvent.click(
      screen.getByRole('button', { name: 'Link repository' }),
    )

    await waitFor(() => {
      expect(mocks.refetch).toHaveBeenCalledTimes(1)
    })

    expect(mocks.mutate).toHaveBeenCalledWith({
      mutation: LINK_GITHUB_REPOSITORY,
      fetchPolicy: 'no-cache',
      variables: {
        input: {
          organizationId: props.organizationId,
          projectId: props.projectId,
          repositoryId: 'repository-1',
        },
      },
    })
  })

  it('unlinks existing repository mappings', async () => {
    setup(true)

    fireEvent.click(
      screen.getByRole('button', { name: 'Unlink repository' }),
    )

    await waitFor(() => {
      expect(mocks.refetch).toHaveBeenCalledTimes(1)
    })

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        mutation: UNLINK_GITHUB_REPOSITORY,
      }),
    )
  })

  it('prevents linking removed repositories', () => {
    setup(false, 'REMOVED')

    const button = screen.getByRole(
      'button',
      { name: 'Link repository' },
    ) as HTMLButtonElement

    expect(button.disabled).toBe(true)
    fireEvent.click(button)

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('does not display connections from another tenant', () => {
    setup(false, 'ACTIVE', 'other-tenant')

    expect(screen.queryByText('synthetic-account')).toBeNull()

    expect(
      screen.queryByRole('button', { name: 'Link repository' }),
    ).toBeNull()
  })

  it('requires confirmation before disconnecting', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)

    setup()

    fireEvent.click(
      screen.getByRole('button', { name: 'Disconnect' }),
    )

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('disconnects the selected workspace connection', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    setup()

    fireEvent.click(
      screen.getByRole('button', { name: 'Disconnect' }),
    )

    await waitFor(() => {
      expect(mocks.refetch).toHaveBeenCalledTimes(1)
    })

    expect(mocks.mutate).toHaveBeenCalledWith({
      mutation: DISCONNECT_GITHUB_CONNECTION,
      fetchPolicy: 'no-cache',
      variables: {
        organizationId: props.organizationId,
        connectionId: 'connection-1',
      },
    })
  })
})
