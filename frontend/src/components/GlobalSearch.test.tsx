import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import GlobalSearch from './GlobalSearch'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  version: 1,
}))

vi.mock('@apollo/client/react', () => {
  const client = { query: mocks.query }

  return {
    useApolloClient: () => client,
  }
})

vi.mock('../lib/auth-tokens', () => ({
  getSessionVersion: () => mocks.version,
}))

const organizations = [
  { id: 'org-1', name: 'Engineering', slug: 'engineering' },
  { id: 'org-2', name: 'Design', slug: 'design' },
]

function result(
  label = 'Dashboard API',
  organizationId = 'org-1',
) {
  return {
    data: {
      globalSearch: {
        organizationId,
        projects: { items: [], hasMore: false },
        tasks: {
          items: [{
            id: 'task-1',
            label,
            projectId: 'project-1',
          }],
          hasMore: false,
        },
        members: { items: [], hasMore: false },
      },
    },
  }
}

function enter(term: string) {
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: term },
  })
}

async function open(onSelect = vi.fn()) {
  const onClose = vi.fn()

  render(
    <GlobalSearch
      userId="user-1"
      onClose={onClose}
      onSelect={onSelect}
    />,
  )

  await screen.findByRole('option', { name: 'Engineering' })

  return onClose
}

beforeEach(() => {
  mocks.version = 1
  mocks.query.mockReset()

  mocks.query.mockResolvedValueOnce({
    data: { myOrganizations: organizations },
  })

  Object.defineProperty(
    HTMLDialogElement.prototype,
    'showModal',
    {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute('open', '')
      },
    },
  )

  Object.defineProperty(
    HTMLDialogElement.prototype,
    'close',
    {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute('open')
      },
    },
  )
})

afterEach(cleanup)

describe('Global Search', () => {


  it('selects an exact task by organization, project and task ID', async () => {
    const onSelect = vi.fn()

    await open(onSelect)

    mocks.query.mockResolvedValue(result())

    enter('dashboard')

    fireEvent.click(await screen.findByRole('button', {
      name: 'Dashboard API',
    }))

    expect(onSelect).toHaveBeenCalledExactlyOnceWith({
      kind: 'tasks',
      organizationId: 'org-1',
      projectId: 'project-1',
      id: 'task-1',
    })
  })

  it('prevents navigation from a previous session', async () => {
    const onSelect = vi.fn()

    await open(onSelect)

    mocks.query.mockResolvedValue(result())

    enter('dashboard')

    const item = await screen.findByRole('button', {
      name: 'Dashboard API',
    })

    mocks.version += 1

    fireEvent.click(item)

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('loads the next result page with bounded pagination', async () => {
    await open()

    const first = result()

    first.data.globalSearch.tasks.hasMore = true

    mocks.query
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(result('Next page task'))

    enter('dashboard')

    await screen.findByText('Dashboard API')

    fireEvent.click(screen.getByRole('button', {
      name: 'Next',
    }))

    expect(await screen.findByText('Next page task'))
      .toBeInTheDocument()

    expect(screen.getByText('Page 2')).toBeInTheDocument()

    expect(screen.getByRole('button', {
      name: 'Next',
    })).toBeDisabled()

    expect(mocks.query.mock.calls[2][0].variables.input)
      .toEqual({
        organizationId: 'org-1',
        search: 'dashboard',
        limit: 10,
        offset: 10,
      })
  })

  it('closes through the native dialog cancel event', async () => {
    const onClose = await open()

    fireEvent(
      screen.getByRole('dialog'),
      new Event('cancel', { cancelable: true }),
    )

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('loads organizations without caching private data', async () => {
    await open()

    expect(mocks.query.mock.calls[0][0].fetchPolicy)
      .toBe('no-cache')
  })

  it('does not search a single character', async () => {
    await open()

    enter('a')

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 700))
    })

    expect(mocks.query).toHaveBeenCalledTimes(1)
  })

  it('debounces rapid input and returns scoped results', async () => {
    await open()

    mocks.query.mockResolvedValue(result())

    enter('da')
    enter('dash')
    enter('dashboard')

    expect(await screen.findByText('Dashboard API'))
      .toBeInTheDocument()

    expect(mocks.query).toHaveBeenCalledTimes(2)

    expect(mocks.query.mock.calls[1][0]).toMatchObject({
      fetchPolicy: 'no-cache',
      variables: {
        input: {
          organizationId: 'org-1',
          search: 'dashboard',
          limit: 10,
          offset: 0,
        },
      },
    })
  })

  it('rejects results from an unexpected organization', async () => {
    await open()

    mocks.query.mockResolvedValue(
      result('Private task', 'wrong-org'),
    )

    enter('dashboard')

    expect(await screen.findByRole('alert'))
      .toHaveTextContent('Unable to complete search')

    expect(screen.queryByText('Private task')).toBeNull()
  })

  it('ignores an older response after organization changes', async () => {
    await open()

    let complete!: (value: ReturnType<typeof result>) => void

    mocks.query
      .mockImplementationOnce(() =>
        new Promise(resolve => { complete = resolve }),
      )
      .mockResolvedValueOnce(
        result('Design dashboard', 'org-2'),
      )

    enter('dashboard')

    await waitFor(() => {
      expect(mocks.query).toHaveBeenCalledTimes(2)
    }, { timeout: 2000 })

    fireEvent.change(screen.getByLabelText('Organization'), {
      target: { value: 'org-2' },
    })

    expect(await screen.findByText('Design dashboard'))
      .toBeInTheDocument()

    await act(async () => {
      complete(result('Old organization private task'))
    })

    expect(screen.queryByText(
      'Old organization private task',
    )).toBeNull()
  })

  it('discards search responses after the session changes', async () => {
    await open()

    let complete!: (value: ReturnType<typeof result>) => void

    mocks.query.mockImplementationOnce(() =>
      new Promise(resolve => { complete = resolve }),
    )

    enter('dashboard')

    await waitFor(() => {
      expect(mocks.query).toHaveBeenCalledTimes(2)
    }, { timeout: 2000 })

    mocks.version += 1

    await act(async () => {
      complete(result('Previous session task'))
    })

    expect(screen.queryByText('Previous session task'))
      .toBeNull()
  })

  it('does not expose unexpected server error details', async () => {
    await open()

    mocks.query.mockRejectedValue(
      new Error('Synthetic private database details'),
    )

    enter('dashboard')

    expect(await screen.findByRole('alert'))
      .toHaveTextContent('Unable to complete search')

    expect(screen.queryByText(
      'Synthetic private database details',
    )).toBeNull()
  })

  it('closes through the accessible close control', async () => {
    const onClose = await open()

    fireEvent.click(screen.getByRole('button', {
      name: 'Close search',
    }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
