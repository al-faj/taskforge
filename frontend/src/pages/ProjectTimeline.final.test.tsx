import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import TimelineWorkspace from './ProjectTimeline'
import { ORGANIZATION_PROJECTS } from './tasks.graphql'
import {
  PROJECT_TIMELINE,
  UPDATE_TIMELINE_TASK,
  UPDATE_TIMELINE_SUBTASK,
} from './project-timeline.graphql'

const organizationId = 'org-1'
const projectId = 'project-1'

const root = {
  id: 'root-1',
  parentId: null,
  title: 'Backend API',
  status: 'IN_PROGRESS',
  priority: 'HIGH',
  assigneeId: null,
  startDate: '2027-01-01T10:00:00.000Z',
  dueDate: '2027-01-10T10:00:00.000Z',
  progress: 50,
}

const child = {
  ...root,
  id: 'child-1',
  parentId: root.id,
  title: 'Authentication',
  startDate: '2027-01-02T10:00:00.000Z',
  dueDate: '2027-01-05T10:00:00.000Z',
}

function timelineMock(
  tasks: (Omit<typeof root, 'parentId'> & {
    parentId: string | null
  })[] = [root],
  id = projectId,
  archived = false,
  dependencies: { taskId: string; blockingTaskId: string }[] = [],
) {
  return {
    request: {
      query: PROJECT_TIMELINE,
      variables: { organizationId, projectId: id },
    },
    result: {
      data: {
        projectTimeline: {
          projectId: id,
          archived,
          canEditSchedule: !archived,
          progress: 50,
          tasks,
          dependencies,
        },
      },
    },
  }
}

async function open() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Timeline view' }),
  )

  await screen.findByText('Project progress: 50%')
}

describe('Final timeline behavior', () => {
  it('renders scheduled tasks and dependency connections', async () => {
    render(
      <MockedProvider mocks={[
        timelineMock(
          [root, child],
          projectId,
          false,
          [{ taskId: root.id, blockingTaskId: child.id }],
        ),
      ]}>
        <TimelineWorkspace
          organizationId={organizationId}
          projectId={projectId}
          canManage
          onSaved={vi.fn(async () => undefined)}
        >
          Task list
        </TimelineWorkspace>
      </MockedProvider>,
    )

    await open()

    expect(screen.getByRole('img', {
      name: 'Backend API: 50% complete',
    })).toBeInTheDocument()

    expect(screen.getByTestId('timeline-dependency')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Hide dependencies' }),
    )

    expect(
      screen.queryByTestId('timeline-dependency'),
    ).not.toBeInTheDocument()
  })

  it('rejects invalid schedule dates before mutation', async () => {
    render(
      <MockedProvider mocks={[timelineMock()]}>
        <TimelineWorkspace
          organizationId={organizationId}
          projectId={projectId}
          canManage
          onSaved={vi.fn(async () => undefined)}
        >
          Task list
        </TimelineWorkspace>
      </MockedProvider>,
    )

    await open()

    fireEvent.change(
      screen.getByLabelText('Select task to edit schedule'),
      { target: { value: root.id } },
    )

    fireEvent.change(
      screen.getByLabelText('Start date (UTC)'),
      { target: { value: '2027-01-20T10:00' } },
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Save schedule' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Start date must not be later than the due date.',
    )
  })

  it.each([
    { task: root, mutation: UPDATE_TIMELINE_TASK, field: 'updateTask' },
    { task: child, mutation: UPDATE_TIMELINE_SUBTASK, field: 'updateSubtask' },
  ])('saves schedules for $task.title', async ({ task, mutation, field }) => {
    const onSaved = vi.fn(async () => undefined)
    const newDate = '2027-01-03T11:00:00.000Z'
    const tasks = task.parentId ? [root, child] : [root]

    const mocks = [
      timelineMock(tasks),
      {
        request: {
          query: mutation,
          variables: {
            input: {
              organizationId,
              taskId: task.id,
              startDate: newDate,
            },
          },
        },
        result: {
          data: {
            [field]: { id: task.id },
          },
        },
      },
      timelineMock(tasks.map(item =>
        item.id === task.id
          ? { ...item, startDate: newDate }
          : item,
      )),
    ]

    render(
      <MockedProvider mocks={mocks}>
        <TimelineWorkspace
          organizationId={organizationId}
          projectId={projectId}
          canManage
          onSaved={onSaved}
        >
          Task list
        </TimelineWorkspace>
      </MockedProvider>,
    )

    await open()

    fireEvent.change(
      screen.getByLabelText('Select task to edit schedule'),
      { target: { value: task.id } },
    )

    fireEvent.change(
      screen.getByLabelText('Start date (UTC)'),
      { target: { value: '2027-01-03T11:00' } },
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Save schedule' }),
    )

    expect(await screen.findByText(
      'Schedule updated successfully.',
    )).toBeInTheDocument()

    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('opens archived project timelines without editing permission', async () => {
    const archivedId = 'archived-project'

    render(
      <MockedProvider mocks={[
        {
          request: {
            query: ORGANIZATION_PROJECTS,
            variables: {
              organizationId,
              includeArchived: true,
            },
          },
          result: {
            data: {
              projects: [
                {
                  id: archivedId,
                  organizationId,
                  name: 'Archived launch',
                  status: 'ARCHIVED',
                },
                {
                  id: 'active-project',
                  organizationId,
                  name: 'Active launch',
                  status: 'ACTIVE',
                },
              ],
            },
          },
        },
        timelineMock([root], archivedId, true),
      ]}>
        <TimelineWorkspace
          organizationId={organizationId}
          projectId=""
          canManage
          onSaved={vi.fn(async () => undefined)}
        >
          Task list
        </TimelineWorkspace>
      </MockedProvider>,
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Archived timelines' }),
    )

    fireEvent.change(
      await screen.findByLabelText('Archived project'),
      { target: { value: archivedId } },
    )

    expect(await screen.findByText(
      'Read-only schedule',
    )).toBeInTheDocument()

    expect(screen.queryByLabelText(
      'Select task to edit schedule',
    )).not.toBeInTheDocument()

    expect(screen.queryByRole('option', {
      name: 'Active launch',
    })).not.toBeInTheDocument()
  })

  it('does not retain old project content after switching scope', async () => {
    const nextProject = 'project-2'
    const nextTask = { ...root, id: 'next-task', title: 'New project task' }

    const mocks = [
      timelineMock(),
      timelineMock([nextTask], nextProject),
    ]

    function workspace(id: string) {
      return (
        <MockedProvider mocks={mocks}>
          <TimelineWorkspace
            key={id}
            organizationId={organizationId}
            projectId={id}
            canManage
            onSaved={vi.fn(async () => undefined)}
          >
            Task list
          </TimelineWorkspace>
        </MockedProvider>
      )
    }

    const { rerender } = render(workspace(projectId))

    await open()

    rerender(workspace(nextProject))

    expect(screen.queryByRole('img', {
      name: 'Backend API: 50% complete',
    })).not.toBeInTheDocument()

    await open()

    await waitFor(() => expect(screen.getByRole('img', {
      name: 'New project task: 50% complete',
    })).toBeInTheDocument())
  })
})
