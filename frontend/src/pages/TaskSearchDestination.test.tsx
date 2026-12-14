import { gql } from '@apollo/client'
import { MockedProvider } from '@apollo/client/testing/react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import Tasks from './Tasks'
import {
  MY_ORGANIZATIONS,
  ORGANIZATION_MEMBERS,
  ORGANIZATION_PROJECTS,
  SEARCH_PROJECT_TASKS,
  TASK_PROJECT_MEMBERS,
} from './tasks.graphql'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: {
      id: 'user-1',
      name: 'Alex',
      email: 'alex@example.test',
    },
  }),
}))

vi.mock('./TaskDetailsPanel', () => ({
  TaskDetailsPanel: ({
    task,
    onClose,
  }: {
    task: { title: string }
    onClose: () => void
  }) => (
    <section aria-label="Selected task details">
      <h2>{task.title}</h2>
      <button onClick={onClose}>Close selected task</button>
    </section>
  ),
}))

const DIRECT_TASK = gql`
  query SearchDestinationTask($organizationId: ID!, $taskId: ID!) {
    task(organizationId: $organizationId, taskId: $taskId) {
      id organizationId projectId parentId title description
      status priority createdById assigneeId dueDate createdAt updatedAt
    }
  }
`

const organizationId = 'org-1'
const projectId = 'project-1'

const selectedTask = {
  id: 'task-51',
  organizationId,
  projectId,
  parentId: null,
  title: 'Task outside current page',
  description: null,
  status: 'TODO',
  priority: 'MEDIUM',
  createdById: 'user-1',
  assigneeId: null,
  dueDate: null,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
}

function setup(outcome: 'success' | 'denied' | 'wrong-project') {
  const mocks = [
    {
      request: { query: MY_ORGANIZATIONS },
      result: {
        data: {
          myOrganizations: [{
            id: organizationId,
            name: 'QA Org',
            slug: 'qa-org',
          }],
        },
      },
    },
    {
      request: {
        query: ORGANIZATION_MEMBERS,
        variables: { organizationId },
      },
      result: {
        data: {
          organizationMembers: [{
            id: 'member-1',
            role: 'ADMIN',
            user: {
              id: 'user-1',
              name: 'Alex',
              email: 'alex@example.test',
            },
          }],
        },
      },
    },
    {
      request: {
        query: ORGANIZATION_PROJECTS,
        variables: {
          organizationId,
          includeArchived: false,
        },
      },
      result: {
        data: {
          projects: [{
            id: projectId,
            organizationId,
            name: 'Launch',
            status: 'ACTIVE',
          }],
        },
      },
    },
    {
      request: {
        query: TASK_PROJECT_MEMBERS,
        variables: { organizationId, projectId },
      },
      result: {
        data: {
          projectMembers: [{ userId: 'user-1' }],
        },
      },
    },
    {
      request: {
        query: SEARCH_PROJECT_TASKS,
        variables: {
          organizationId,
          projectId,
          filters: {
            sortBy: 'CREATED_AT',
            sortDirection: 'DESC',
            limit: 10,
            offset: 0,
          },
        },
      },
      result: {
        data: {
          searchProjectTasks: {
            tasks: [],
            totalCount: 0,
            hasNextPage: false,
            limit: 10,
            offset: 0,
          },
        },
      },
    },
    {
      request: {
        query: DIRECT_TASK,
        variables: {
          organizationId,
          taskId: selectedTask.id,
        },
      },
      ...(outcome === 'denied'
        ? { error: new Error('Forbidden') }
        : {
          result: {
            data: {
              task: {
                ...selectedTask,
                projectId: outcome === 'wrong-project'
                  ? 'restricted-project'
                  : projectId,
              },
            },
          },
        }),
    },
  ]

  return render(
    <MockedProvider mocks={mocks}>
      <Tasks
        searchTarget={{
          kind: 'tasks',
          organizationId,
          projectId,
          id: selectedTask.id,
        }}
      />
    </MockedProvider>,
  )
}

describe('Direct task search destination', () => {
  it('opens a selected task outside the current task page', async () => {
    setup('success')

    expect(await screen.findByRole('heading', {
      name: selectedTask.title,
    })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', {
      name: 'Close selected task',
    }))

    expect(screen.queryByRole('region', {
      name: 'Selected task details',
    })).not.toBeInTheDocument()
  })

  it('does not expose details when access is rejected', async () => {
    setup('denied')

    expect(await screen.findByText(
      'The selected task is no longer available or accessible.',
    )).toBeInTheDocument()

    expect(screen.queryByRole('region', {
      name: 'Selected task details',
    })).not.toBeInTheDocument()
  })

  it('rejects a response from a mismatched project', async () => {
    setup('wrong-project')

    await screen.findByText('No tasks found')

    await waitFor(() => {
      expect(screen.queryByText(
        'Opening selected task…',
      )).not.toBeInTheDocument()
    })

    expect(screen.queryByRole('region', {
      name: 'Selected task details',
    })).not.toBeInTheDocument()
  })
})
