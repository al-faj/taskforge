import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import TimelineWorkspace from './ProjectTimeline'
import { PROJECT_TIMELINE } from './project-timeline.graphql'

function setup(
  canEdit: boolean,
  archived = false,
  canManage = canEdit,
) {
  const organizationId = 'org-1'
  const projectId = 'project-1'

  const mocks = [{
    request: {
      query: PROJECT_TIMELINE,
      variables: { organizationId, projectId },
    },
    result: {
      data: {
        projectTimeline: {
          projectId,
          archived,
          canEditSchedule: canEdit,
          progress: 50,
          tasks: [{
            id: 'task-1',
            parentId: null,
            title: 'Backend development',
            status: 'IN_PROGRESS',
            priority: 'HIGH',
            assigneeId: null,
            startDate: null,
            dueDate: null,
            progress: 50,
          }],
          dependencies: [],
        },
      },
    },
  }]

  render(
    <MockedProvider mocks={mocks}>
      <TimelineWorkspace
        organizationId={organizationId}
        projectId={projectId}
        canManage={canManage}
        onSaved={vi.fn(async () => undefined)}
      >
        <div>Existing task list</div>
      </TimelineWorkspace>
    </MockedProvider>,
  )
}

async function openTimeline() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Timeline view' }),
  )

  await screen.findByText('Project progress: 50%')
}

describe('Project timeline workspace', () => {
  it('preserves the existing default list view', () => {
    setup(true)

    expect(
      screen.getByText('Existing task list'),
    ).toBeInTheDocument()
  })

  it('renders progress and unscheduled tasks', async () => {
    setup(true)
    await openTimeline()

    expect(
      screen.getByText('Unscheduled'),
    ).toBeInTheDocument()
  })

  it('keeps employee timelines read-only', async () => {
    setup(false)
    await openTimeline()

    expect(
      screen.getByText('Read-only schedule'),
    ).toBeInTheDocument()

    expect(
      screen.queryByLabelText('Select task to edit schedule'),
    ).not.toBeInTheDocument()
  })

  it('keeps archived timelines read-only', async () => {
    setup(true, true)
    await openTimeline()

    expect(
      screen.queryByLabelText('Select task to edit schedule'),
    ).not.toBeInTheDocument()
  })

  it('denies editing when local permissions are unavailable', async () => {
    setup(true, false, false)
    await openTimeline()

    expect(
      screen.queryByLabelText('Select task to edit schedule'),
    ).not.toBeInTheDocument()
  })

  it('allows authorized users to edit schedules', async () => {
    setup(true)
    await openTimeline()

    fireEvent.change(
      screen.getByLabelText('Select task to edit schedule'),
      { target: { value: 'task-1' } },
    )

    expect(
      screen.getByLabelText('Start date (UTC)'),
    ).toBeInTheDocument()

    expect(
      screen.getByLabelText('Due date (UTC)'),
    ).toBeInTheDocument()
  })

  it('allows switching back to the existing task list', async () => {
    setup(true)
    await openTimeline()

    fireEvent.click(
      screen.getByRole('button', { name: 'List view' }),
    )

    expect(
      screen.getByText('Existing task list'),
    ).toBeInTheDocument()

    expect(
      screen.queryByText('Project Timeline'),
    ).not.toBeInTheDocument()
  })
})
