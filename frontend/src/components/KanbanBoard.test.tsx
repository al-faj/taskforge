import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import KanbanBoard, { type KanbanStatus } from './KanbanBoard'

const tasks = [
  {
    id: 'task-1',
    title: 'Implement API',
    status: 'TODO' as const,
    priority: 'HIGH',
  },
  {
    id: 'task-2',
    title: 'Review dashboard',
    status: 'IN_REVIEW' as const,
    priority: 'MEDIUM',
  },
]

function setup(
  canMove = (
    task: typeof tasks[number],
    status: KanbanStatus,
  ) => task.id === 'task-1' && status === 'IN_PROGRESS',
  busy = false,
) {
  const onMove = vi.fn()
  const onOpen = vi.fn()

  render(
    <KanbanBoard
      tasks={tasks}
      busy={busy}
      canMove={canMove}
      onMove={onMove}
      onOpen={onOpen}
    />,
  )

  return { onMove, onOpen }
}

function transfer() {
  return {
    setData: vi.fn(),
    getData: vi.fn(),
    effectAllowed: 'none',
    dropEffect: 'none',
  }
}

function column(name: string) {
  return screen.getByRole('region', { name })
}

function card() {
  return screen.getByRole('article', {
    name: 'Implement API',
  })
}

afterEach(cleanup)

describe('Kanban board', () => {
  it('groups tasks by their actual status', () => {
    setup()

    expect(within(column('To do'))
      .getByText('Implement API')).toBeTruthy()

    expect(within(column('In review'))
      .getByText('Review dashboard')).toBeTruthy()

    expect(within(column('Done'))
      .getByText('No tasks')).toBeTruthy()
  })

  it('supports an authorized drag and drop', () => {
    const { onMove } = setup()
    const dataTransfer = transfer()

    fireEvent.dragStart(card(), { dataTransfer })
    fireEvent.dragOver(column('In progress'), { dataTransfer })
    fireEvent.drop(column('In progress'), { dataTransfer })

    expect(onMove).toHaveBeenCalledExactlyOnceWith(
      tasks[0],
      'IN_PROGRESS',
    )
  })

  it('rejects forbidden status transitions', () => {
    const { onMove } = setup()
    const dataTransfer = transfer()

    fireEvent.dragStart(card(), { dataTransfer })
    fireEvent.drop(column('Done'), { dataTransfer })

    expect(onMove).not.toHaveBeenCalled()
  })

  it('ignores externally supplied drag data', () => {
    const { onMove } = setup()
    const dataTransfer = transfer()

    dataTransfer.getData.mockReturnValue('task-1')

    fireEvent.drop(column('In progress'), { dataTransfer })

    expect(onMove).not.toHaveBeenCalled()
  })

  it('rejects drops after dragging is cancelled', () => {
    const { onMove } = setup()
    const dataTransfer = transfer()

    fireEvent.dragStart(card(), { dataTransfer })
    fireEvent.dragEnd(card(), { dataTransfer })
    fireEvent.drop(column('In progress'), { dataTransfer })

    expect(onMove).not.toHaveBeenCalled()
  })

  it('does not expose movement controls for unauthorized tasks', () => {
    setup(() => false)

    expect(card().getAttribute('draggable')).toBe('false')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('supports keyboard and mobile status controls', () => {
    const { onMove } = setup()

    fireEvent.change(
      screen.getByRole('combobox', {
        name: 'Move Implement API',
      }),
      { target: { value: 'IN_PROGRESS' } },
    )

    expect(onMove).toHaveBeenCalledExactlyOnceWith(
      tasks[0],
      'IN_PROGRESS',
    )
  })

  it('prevents movement while a mutation is pending', () => {
    const { onMove } = setup(() => true, true)

    expect(card().getAttribute('draggable')).toBe('false')
    expect(screen.queryByRole('combobox')).toBeNull()

    fireEvent.drop(column('Done'), {
      dataTransfer: transfer(),
    })

    expect(onMove).not.toHaveBeenCalled()
  })

  it('opens the existing task details action', () => {
    const { onOpen } = setup()

    fireEvent.click(screen.getByRole('button', {
      name: 'Implement API',
    }))

    expect(onOpen).toHaveBeenCalledExactlyOnceWith(tasks[0])
  })

  it('preserves review approval action labels', () => {
    setup(
      (task, status) =>
        task.status === 'IN_REVIEW' &&
        (status === 'DONE' || status === 'IN_PROGRESS'),
    )

    const select = screen.getByRole('combobox', {
      name: 'Move Review dashboard',
    })

    expect(within(select).getByRole('option', {
      name: 'Approve',
    })).toBeTruthy()

    expect(within(select).getByRole('option', {
      name: 'Request changes',
    })).toBeTruthy()
  })
})
