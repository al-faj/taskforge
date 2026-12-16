import { gql } from '@apollo/client'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import Tasks from './Tasks'
import { MY_ORGANIZATIONS, ORGANIZATION_MEMBERS, ORGANIZATION_PROJECTS, SEARCH_PROJECT_TASKS, TASK_PROJECT_MEMBERS } from './tasks.graphql'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: 'Alex', email: 'alex@example.test' } }),
}))

const CHANGE_TASK_STATUS = gql`
  mutation ChangeTaskStatus($input: ChangeTaskStatusInput!) {
    changeTaskStatus(input: $input) {
      id
      organizationId
      projectId
      title
      description
      status
      priority
      createdById
      assigneeId
      dueDate
      createdAt
      updatedAt
    }
  }
`

const organizationId = 'org-1'
const projectId = 'project-1'
const task = {
  id: 'task-1', organizationId, projectId, parentId: null,
  title: 'Plan launch', description: null, status: 'TODO', priority: 'MEDIUM',
  createdById: 'manager-1', assigneeId: 'user-1', dueDate: null,
  createdAt: '2026-11-20T00:00:00Z', updatedAt: '2026-11-20T00:00:00Z',
}

function renderTasks(
  role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE' | 'missing' | 'error',
  taskItems = [task],
  options: {
    move?: 'success' | 'blocked'
    paginated?: boolean
    refreshDelay?: number
    onRefresh?: () => void
  } = {},
) {
  const members = role === 'missing' ? [] : [
    { id: 'member-1', role, user: { id: 'user-1', name: 'Alex', email: 'alex@example.test' } },
    { id: 'member-2', role: 'ADMIN', user: { id: 'admin-1', name: 'Admin User', email: 'admin@example.test' } },
    { id: 'member-3', role: 'MANAGER', user: { id: 'manager-1', name: 'Manager User', email: 'manager@example.test' } },
    { id: 'member-4', role: 'EMPLOYEE', user: { id: 'employee-1', name: 'Eligible Employee', email: 'employee@example.test' } },
    { id: 'member-5', role: 'EMPLOYEE', user: { id: 'employee-2', name: 'Outside Project', email: 'outside@example.test' } },
  ]
  const mocks = [
    { request: { query: MY_ORGANIZATIONS }, result: { data: { myOrganizations: [{ id: organizationId, name: 'QA Org', slug: 'qa-org' }] } } },
    role === 'error'
      ? { request: { query: ORGANIZATION_MEMBERS, variables: { organizationId } }, error: new Error('Membership unavailable') }
      : { request: { query: ORGANIZATION_MEMBERS, variables: { organizationId } }, result: { data: { organizationMembers: members } } },
    { request: { query: ORGANIZATION_PROJECTS, variables: { organizationId, includeArchived: false } }, result: { data: { projects: [{ id: projectId, organizationId, name: 'Launch', status: 'ACTIVE' }] } } },
    { request: { query: TASK_PROJECT_MEMBERS, variables: { organizationId, projectId } }, result: { data: { projectMembers: [{ userId: 'user-1' }, { userId: 'admin-1' }, { userId: 'manager-1' }, { userId: 'employee-1' }] } } },
    { request: { query: SEARCH_PROJECT_TASKS, variables: { organizationId, projectId, filters: { sortBy: 'CREATED_AT', sortDirection: 'DESC', limit: 10, offset: 0 } } }, result: { data: { searchProjectTasks: { tasks: taskItems, totalCount: taskItems.length, hasNextPage: false, limit: 10, offset: 0 } } } },
  ]
  const boardVariables = {
    organizationId,
    projectId,
    filters: {
      sortBy: 'CREATED_AT',
      sortDirection: 'DESC',
      limit: 50,
      offset: 0,
    },
  }

  const changedTask = {
    ...task,
    status: 'IN_PROGRESS',
    updatedAt: '2026-11-21T00:00:00Z',
  }

  const boardMocks = [
    {
      request: {
        query: SEARCH_PROJECT_TASKS,
        variables: boardVariables,
      },
      result: {
        data: {
          searchProjectTasks: {
            tasks: taskItems,
            totalCount: options.paginated ? 51 : taskItems.length,
            hasNextPage: Boolean(options.paginated),
            limit: 50,
            offset: 0,
          },
        },
      },
    },
    ...(options.move ? [{
      request: {
        query: CHANGE_TASK_STATUS,
        variables: {
          input: {
            organizationId,
            taskId: task.id,
            status: 'IN_PROGRESS',
            expectedStatus: 'TODO',
          },
        },
      },
      ...(options.move === 'blocked'
        ? { error: new Error('Complete blocking tasks before starting work') }
        : { result: { data: { changeTaskStatus: changedTask } } }),
    }] : []),
    ...(options.move === 'success' ? [{
      request: {
        query: SEARCH_PROJECT_TASKS,
        variables: boardVariables,
      },
      delay: options.refreshDelay ?? 0,
      result: () => {
        options.onRefresh?.()
        return {
        data: {
          searchProjectTasks: {
            tasks: [changedTask],
            totalCount: 1,
            hasNextPage: false,
            limit: 50,
            offset: 0,
          },
        },
        }
      },
    }] : []),
    ...(options.paginated ? [{
      request: {
        query: SEARCH_PROJECT_TASKS,
        variables: {
          ...boardVariables,
          filters: {
            ...boardVariables.filters,
            offset: 50,
          },
        },
      },
      result: {
        data: {
          searchProjectTasks: {
            tasks: [{
              ...task,
              id: 'task-51',
              title: 'Last page task',
            }],
            totalCount: 51,
            hasNextPage: false,
            limit: 50,
            offset: 50,
          },
        },
      },
    }] : []),
  ]

  return render(
    <MockedProvider mocks={[
      ...mocks,
      ...boardMocks,
      ...mocks.filter(mock =>
        mock.request.query === SEARCH_PROJECT_TASKS
      ),
    ]}>
      <Tasks />
    </MockedProvider>,
  )
}

describe('task permission controls', () => {
  it('does not show creation or ownership controls before permissions load', () => {
    renderTasks('MANAGER')
    expect(screen.queryByRole('button', { name: /Create task/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Create a task' })).not.toBeInTheDocument()
  })

  it('hides creation and editing from an employee while retaining task actions', async () => {
    renderTasks('EMPLOYEE')
    expect(await screen.findByText('Plan launch')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Create task/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Delete task/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Assignee' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Comments' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getByText('Change status…')).toBeInTheDocument()
  })

  it('does not offer empty-state task creation to employees', async () => {
    renderTasks('EMPLOYEE', [])
    expect(await screen.findByText('No tasks found')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create first task' })).not.toBeInTheDocument()
    expect(screen.getByText('No tasks have been added to this project yet.')).toBeInTheDocument()
  })

  it('does not assume management permission when membership is unavailable', async () => {
    renderTasks('missing')
    expect(await screen.findByText('Plan launch')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Create task/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })

  it('shows a membership error without exposing task management', async () => {
    renderTasks('error')
    expect(await screen.findByText('Unable to load tasks workspace')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Create task/i })).not.toBeInTheDocument()
  })

  it.each(['ADMIN', 'MANAGER'] as const)('allows %s to open task creation', async (role) => {
    renderTasks(role)
    await screen.findByText('Plan launch')
    const button = await screen.findByRole('button', { name: /Create task/i })
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(screen.getByRole('dialog', { name: 'Create a task' })).toBeInTheDocument()
  })

  it('offers only project employees to a manager, without adding organization members implicitly', async () => {
    renderTasks('MANAGER')
    await screen.findByText('Plan launch')
    fireEvent.click(screen.getByRole('button', { name: /Create task/i }))
    const assignee = screen.getByRole('combobox', { name: /Assignee/i })
    await waitFor(() => expect(assignee).toBeEnabled())
    expect(screen.getByRole('option', { name: 'Eligible Employee (EMPLOYEE)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Admin User|Manager User|Outside Project/ })).not.toBeInTheDocument()
  })

  it('preserves admin assignment options for project members of any role', async () => {
    renderTasks('ADMIN')
    await screen.findByText('Plan launch')
    fireEvent.click(screen.getByRole('button', { name: /Create task/i }))
    const assignee = screen.getByRole('combobox', { name: /Assignee/i })
    await waitFor(() => expect(assignee).toBeEnabled())
    expect(screen.getByRole('option', { name: 'Admin User (ADMIN)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Manager User (MANAGER)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Eligible Employee (EMPLOYEE)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Outside Project/ })).not.toBeInTheDocument()
  })
})


describe('Kanban integration', () => {
  async function openBoard() {
    await screen.findByText('Plan launch')

    fireEvent.click(screen.getByRole('button', {
      name: 'Kanban board',
    }))

    return screen.findByRole('region', { name: 'To do' })
  }

  it('switches from the existing task list to the Kanban board', async () => {
    renderTasks('ADMIN')

    const column = await openBoard()

    expect(within(column).getByText('Plan launch'))
      .toBeInTheDocument()

    expect(screen.getByRole('region', { name: 'In progress' }))
      .toBeInTheDocument()

    expect(screen.getByRole('region', { name: 'In review' }))
      .toBeInTheDocument()

    expect(screen.getByRole('region', { name: 'Done' }))
      .toBeInTheDocument()
  })

  it('preserves the existing task list when switching back', async () => {
    renderTasks('ADMIN')

    await openBoard()

    fireEvent.click(screen.getByRole('button', {
      name: 'Task list',
    }))

    expect(screen.queryByRole('region', { name: 'To do' }))
      .not.toBeInTheDocument()

    expect(await screen.findByText('Plan launch'))
      .toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByText('Change status…'))
        .toBeInTheDocument()
    })
  })

  it('allows an employee to move their assigned task', async () => {
    renderTasks('EMPLOYEE')

    await openBoard()

    expect(await screen.findByRole('combobox', {
      name: 'Move Plan launch',
    })).toBeInTheDocument()

    expect(screen.queryByRole('option', { name: 'Approve' }))
      .not.toBeInTheDocument()
  })

  it('does not let an employee move another employee task', async () => {
    renderTasks('EMPLOYEE', [{
      ...task,
      assigneeId: 'another-employee',
    }])

    await openBoard()

    expect(screen.queryByRole('combobox', {
      name: 'Move Plan launch',
    })).not.toBeInTheDocument()
  })

  it('prevents employees from approving submitted work', async () => {
    renderTasks('EMPLOYEE', [{
      ...task,
      status: 'IN_REVIEW',
    }])

    await openBoard()

    expect(within(screen.getByRole('region', {
      name: 'In review',
    })).getByText('Plan launch')).toBeInTheDocument()

    expect(screen.queryByRole('combobox', {
      name: 'Move Plan launch',
    })).not.toBeInTheDocument()
  })

  it('preserves manager review controls', async () => {
    renderTasks('MANAGER', [{
      ...task,
      status: 'IN_REVIEW',
    }])

    await openBoard()

    const select = await screen.findByRole('combobox', {
      name: 'Move Plan launch',
    })

    expect(within(select).getByRole('option', {
      name: 'Approve',
    })).toBeInTheDocument()

    expect(within(select).getByRole('option', {
      name: 'Request changes',
    })).toBeInTheDocument()
  })

  it('denies movement when organization membership is unavailable', async () => {
    renderTasks('missing')

    await openBoard()

    expect(screen.queryByRole('combobox', {
      name: 'Move Plan launch',
    })).not.toBeInTheDocument()
  })
})


describe('Kanban mutations', () => {
  async function openBoard() {
    await screen.findByText('Plan launch')

    fireEvent.click(screen.getByRole('button', {
      name: 'Kanban board',
    }))

    const column = await screen.findByRole('region', {
      name: 'To do',
    })

    await within(column).findByText('Plan launch')
  }

  it('moves a task after the mutation succeeds and the board refreshes', async () => {
    renderTasks('ADMIN', [task], { move: 'success' })

    await openBoard()

    const select = await screen.findByRole('combobox', {
      name: 'Move Plan launch',
    })

    fireEvent.change(select, {
      target: { value: 'IN_PROGRESS' },
    })

    await screen.findByText('Task status updated to In progress.')

    await waitFor(() => {
      expect(within(screen.getByRole('region', {
        name: 'In progress',
      })).getByText('Plan launch')).toBeInTheDocument()
    })

    expect(within(screen.getByRole('region', {
      name: 'To do',
    })).queryByText('Plan launch')).not.toBeInTheDocument()
  })

  it('shows the confirmed task move before background reconciliation completes', async () => {
    const onRefresh = vi.fn()

    renderTasks('ADMIN', [task], {
      move: 'success',
      refreshDelay: 1500,
      onRefresh,
    })

    await openBoard()

    fireEvent.change(await screen.findByRole('combobox', {
      name: 'Move Plan launch',
    }), {
      target: { value: 'IN_PROGRESS' },
    })

    await screen.findByText('Task status updated to In progress.')

    expect(onRefresh).not.toHaveBeenCalled()

    expect(within(screen.getByRole('region', {
      name: 'In progress',
    })).getByText('Plan launch')).toBeInTheDocument()

    expect(within(screen.getByRole('region', {
      name: 'To do',
    })).queryByText('Plan launch')).not.toBeInTheDocument()

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledOnce()
    }, { timeout: 3000 })
  })

  it('does not move a task when the backend rejects its dependencies', async () => {
    renderTasks('ADMIN', [task], { move: 'blocked' })

    await openBoard()

    fireEvent.change(await screen.findByRole('combobox', {
      name: 'Move Plan launch',
    }), {
      target: { value: 'IN_PROGRESS' },
    })

    expect(await screen.findByText(
      'Complete blocking tasks before starting work',
    )).toBeInTheDocument()

    expect(within(screen.getByRole('region', {
      name: 'To do',
    })).getByText('Plan launch')).toBeInTheDocument()
  })

  it('requests the next board page using a 50-task offset', async () => {
    renderTasks('ADMIN', [task], { paginated: true })

    await openBoard()

    fireEvent.click(screen.getByRole('button', {
      name: 'Next',
    }))

    expect(await screen.findByText('Last page task'))
      .toBeInTheDocument()

    expect(screen.getByText(
      'Page 2 · 1 displayed · 51 matching tasks',
    )).toBeInTheDocument()
  })
})
