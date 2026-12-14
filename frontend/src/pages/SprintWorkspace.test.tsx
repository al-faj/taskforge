import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import SprintWorkspace from './SprintWorkspace'
import TimelineWorkspace from './ProjectTimeline'
import {
  SPRINT_WORKSPACE,
  ADD_SPRINT_TASK,
  CREATE_SPRINT,
  UPDATE_SPRINT,
  START_SPRINT,
  REMOVE_SPRINT_TASK,
  COMPLETE_SPRINT,
} from './sprints.graphql'

const scope = {
  organizationId: 'org-1',
  projectId: 'project-1',
}

const sprint = {
  id: 'sprint-1',
  name: 'Backend sprint',
  goal: 'Complete backend API',
  status: 'PLANNED',
  startDate: '2027-01-01T00:00:00.000Z',
  endDate: '2027-01-15T00:00:00.000Z',
  startedAt: null,
  completedAt: null,
  baselineTaskCount: null,
  updatedAt: '2026-12-10T00:00:00.000Z',
}

const task = {
  taskId: 'task-1',
  title: 'Build authentication',
  status: 'TODO',
}

function workspace(
  status = 'PLANNED',
  canManage = true,
) {
  const selected = { ...sprint, status }

  return {
    projectId: scope.projectId,
    canManage,
    activeSprintId: status === 'ACTIVE' ? sprint.id : null,
    hasMore: false,
    sprints: [selected],
    selectedSprint: selected,
    board: [] as typeof task[],
    backlog: [task],
    completedTasks: 0,
    totalTasks: 0,
    progress: 0,
    burndownHistoryAvailable: false,
    burndown: [] as {
      at: string
      ideal: number
      actual: number | null
    }[],
    velocity: [],
  }
}

function mock(value = workspace()) {
  return {
    request: {
      query: SPRINT_WORKSPACE,
      variables: { input: { ...scope, page: 0 } },
    },
    result: {
      data: { sprintWorkspace: value },
    },
  }
}

describe('Sprint workspace', () => {
  it('opens from the existing timeline workspace', async () => {
    render(
      <MockedProvider mocks={[mock()]}>
        <TimelineWorkspace
          {...scope}
          canManage
          onSaved={vi.fn(async () => undefined)}
        >
          Existing task list
        </TimelineWorkspace>
      </MockedProvider>,
    )

    expect(screen.getByText('Existing task list')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Sprint board' }),
    )

    expect(await screen.findByText('Sprint management'))
      .toBeInTheDocument()
  })


  it('creates a sprint through the form', async () => {
    const details = {
      ...scope,
      name: 'New sprint',
      goal: null,
      startDate: '2027-01-01T10:00:00.000Z',
      endDate: '2027-01-15T10:00:00.000Z',
    }

    render(
      <MockedProvider mocks={[
        mock(),
        {
          request: {
            query: CREATE_SPRINT,
            variables: { input: details },
          },
          result: {
            data: {
              createSprint: {
                id: 'new-sprint',
                status: 'PLANNED',
              },
            },
          },
        },
        mock(),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'New sprint',
    }))

    fireEvent.change(screen.getByLabelText('Sprint name'), {
      target: { value: details.name },
    })

    fireEvent.change(screen.getByLabelText('Sprint start (UTC)'), {
      target: { value: '2027-01-01T10:00' },
    })

    fireEvent.change(screen.getByLabelText('Sprint end (UTC)'), {
      target: { value: '2027-01-15T10:00' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Save sprint',
    }))

    expect(await screen.findByText('Sprint created successfully.'))
      .toBeInTheDocument()
  })

  it('updates sprint details with the expected version', async () => {
    render(
      <MockedProvider mocks={[
        mock(),
        {
          request: {
            query: UPDATE_SPRINT,
            variables: {
              input: {
                ...scope,
                sprintId: sprint.id,
                expectedUpdatedAt: sprint.updatedAt,
                name: 'Updated sprint name',
                goal: sprint.goal,
                startDate: sprint.startDate,
                endDate: sprint.endDate,
              },
            },
          },
          result: {
            data: {
              updateSprint: {
                id: sprint.id,
                updatedAt: '2026-12-11T00:00:00.000Z',
              },
            },
          },
        },
        mock(),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'Edit sprint',
    }))

    fireEvent.change(screen.getByLabelText('Sprint name'), {
      target: { value: 'Updated sprint name' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Save sprint',
    }))

    expect(await screen.findByText('Sprint updated successfully.'))
      .toBeInTheDocument()
  })

  it('starts a planned sprint', async () => {
    render(
      <MockedProvider mocks={[
        mock(),
        {
          request: {
            query: START_SPRINT,
            variables: {
              input: { ...scope, sprintId: sprint.id },
            },
          },
          result: {
            data: {
              startSprint: {
                id: sprint.id,
                status: 'ACTIVE',
              },
            },
          },
        },
        mock(workspace('ACTIVE')),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'Start sprint',
    }))

    expect(await screen.findByText('Sprint started successfully.'))
      .toBeInTheDocument()

    expect(screen.getByRole('button', {
      name: 'Complete sprint',
    })).toBeInTheDocument()
  })

  it('returns a planned sprint task to the backlog', async () => {
    render(
      <MockedProvider mocks={[
        mock({
          ...workspace(),
          board: [task],
          backlog: [],
          totalTasks: 1,
        }),
        {
          request: {
            query: REMOVE_SPRINT_TASK,
            variables: {
              input: {
                ...scope,
                sprintId: sprint.id,
                taskId: task.taskId,
              },
            },
          },
          result: {
            data: { removeTaskFromSprint: true },
          },
        },
        mock(),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'Remove Build authentication',
    }))

    expect(await screen.findByText('Task returned to backlog.'))
      .toBeInTheDocument()

    expect(screen.getByRole('button', {
      name: 'Add Build authentication to sprint',
    })).toBeInTheDocument()
  })

  it('respects local permission restrictions', async () => {
    render(
      <MockedProvider mocks={[mock()]}>
        <SprintWorkspace {...scope} canManage={false} />
      </MockedProvider>,
    )

    expect(await screen.findByText('Read-only sprint management'))
      .toBeInTheDocument()

    expect(screen.queryByRole('button', {
      name: 'New sprint',
    })).not.toBeInTheDocument()
  })

  it('renders planned sprint and backlog controls', async () => {
    render(
      <MockedProvider mocks={[mock()]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    expect(await screen.findByText('Complete backend API'))
      .toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'Start sprint' }))
      .toBeEnabled()

    expect(screen.getByRole('button', {
      name: 'Add Build authentication to sprint',
    })).toBeEnabled()
  })

  it('honors backend read-only permissions', async () => {
    render(
      <MockedProvider mocks={[mock(workspace('PLANNED', false))]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    expect(await screen.findByText('Read-only sprint management'))
      .toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'New sprint' }))
      .not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Start sprint' }))
      .not.toBeInTheDocument()
  })

  it('moves a backlog task into a planned sprint', async () => {
    const after = {
      ...workspace(),
      board: [task],
      backlog: [],
      totalTasks: 1,
    }

    render(
      <MockedProvider mocks={[
        mock(),
        {
          request: {
            query: ADD_SPRINT_TASK,
            variables: {
              input: {
                ...scope,
                sprintId: sprint.id,
                taskId: task.taskId,
              },
            },
          },
          result: {
            data: { addTaskToSprint: true },
          },
        },
        mock(after),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'Add Build authentication to sprint',
    }))

    expect(await screen.findByText('Task added to sprint.'))
      .toBeInTheDocument()

    expect(screen.getByRole('button', {
      name: 'Remove Build authentication',
    })).toBeInTheDocument()
  })

  it('requires explicit confirmation before completing a sprint', async () => {
    render(
      <MockedProvider mocks={[
        mock(workspace('ACTIVE')),
        {
          request: {
            query: COMPLETE_SPRINT,
            variables: {
              input: { ...scope, sprintId: sprint.id },
            },
          },
          result: {
            data: {
              completeSprint: {
                id: sprint.id,
                status: 'COMPLETED',
              },
            },
          },
        },
        mock(workspace('COMPLETED')),
      ]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    fireEvent.click(await screen.findByRole('button', {
      name: 'Complete sprint',
    }))

    expect(screen.getByText(/Unfinished tasks will return/))
      .toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', {
      name: 'Confirm completion',
    }))

    expect(await screen.findByText('Sprint completed successfully.'))
      .toBeInTheDocument()
  })

  it('renders historical sprint analytics without editing controls', async () => {
    const value = {
      ...workspace('COMPLETED'),
      burndown: [
        { at: sprint.startDate, ideal: 1, actual: 1 },
        { at: sprint.endDate, ideal: 0, actual: null },
      ],
    }

    render(
      <MockedProvider mocks={[mock(value)]}>
        <SprintWorkspace {...scope} canManage />
      </MockedProvider>,
    )

    expect(await screen.findByRole('img', {
      name: 'Sprint burndown chart',
    })).toBeInTheDocument()

    expect(screen.getByText(/Historical events are incomplete/))
      .toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Edit sprint' }))
      .not.toBeInTheDocument()
  })
})
