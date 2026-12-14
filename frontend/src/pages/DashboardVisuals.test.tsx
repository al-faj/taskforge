import {
  render,
  screen,
  cleanup,
} from '@testing-library/react'
import {
  describe,
  it,
  expect,
  afterEach,
} from 'vitest'
import {
  TaskStatusDonut,
  CompletionRing,
  MemberWorkloadBars,
  AnalyticsActivityTimeline,
} from './DashboardVisuals'

afterEach(cleanup)

describe('Dashboard analytics visuals', () => {
  it('renders actual status counts', () => {
    const { container } = render(
      <TaskStatusDonut items={[
        { status: 'TODO', count: 0 },
        { status: 'IN_PROGRESS', count: 1 },
        { status: 'IN_REVIEW', count: 3 },
        { status: 'DONE', count: 2 },
      ]} />
    )

    const chart = screen.getByRole('img', {
      name: /6 total tasks/,
    })

    expect(
      chart.getAttribute('aria-label')
    ).toContain('In review: 3')

    expect(
      container.querySelectorAll('.tf-donut-segment')
    ).toHaveLength(3)
  })

  it('handles an empty task distribution', () => {
    const { container } = render(
      <TaskStatusDonut items={[
        { status: 'TODO', count: 0 },
        { status: 'DONE', count: 0 },
      ]} />
    )

    expect(
      screen.getByText('No tasks to display')
    ).toBeTruthy()

    expect(
      container.querySelectorAll('.tf-donut-segment')
    ).toHaveLength(0)
  })

  it('preserves the supplied progress percentage', () => {
    render(
      <CompletionRing percent={33} />
    )

    expect(
      screen.getByRole('img', {
        name: 'Project progress: 33%',
      })
    ).toBeTruthy()
  })

  it('renders real member completion ratios', () => {
    render(
      <MemberWorkloadBars members={[{
        userId: 'member-1',
        name: 'Demo Member',
        assigned: 4,
        completed: 2,
        overdue: 1,
      }]} />
    )

    expect(
      screen.getByRole('progressbar')
        .getAttribute('aria-valuenow')
    ).toBe('50')

    expect(screen.getByText('2/4')).toBeTruthy()
    expect(screen.getByText('1 overdue')).toBeTruthy()
  })

  it('does not invent progress for unassigned members', () => {
    render(
      <MemberWorkloadBars members={[{
        userId: 'member-1',
        name: 'Demo Member',
        assigned: 0,
        completed: 0,
        overdue: 0,
      }]} />
    )

    expect(
      screen.queryByRole('progressbar')
    ).toBeNull()

    expect(
      screen.getByText('No assigned tasks')
    ).toBeTruthy()
  })

  it('preserves the actual activity and actor', () => {
    render(
      <AnalyticsActivityTimeline activities={[{
        taskId: 'task-1',
        type: 'TASK_STATUS_CHANGED',
        actorName: 'Demo Member',
        createdAt: '2026-12-10T12:00:00Z',
      }]} />
    )

    expect(
      screen.getByText('task status changed')
    ).toBeTruthy()

    expect(screen.getByText('Demo Member')).toBeTruthy()
  })
})
