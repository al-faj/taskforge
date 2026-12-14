import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react'
import GitHubTaskReference from './GitHubTaskReference'

const taskId = '12345678-1234-4234-8234-123456789012'
const originalClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  'clipboard',
)

function mockClipboard(writeText: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
}

afterEach(() => {
  cleanup()

  if (originalClipboard) {
    Object.defineProperty(
      navigator,
      'clipboard',
      originalClipboard,
    )
  } else {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
})

describe('GitHub task reference', () => {
  it('copies the exact task reference', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)

    mockClipboard(writeText)

    render(<GitHubTaskReference taskId={taskId} />)

    fireEvent.click(
      screen.getByRole('button', { name: 'Copy reference' }),
    )

    expect(await screen.findByText('Reference copied.'))
      .toBeTruthy()

    expect(writeText).toHaveBeenCalledWith(
      `[task:${taskId}]`,
    )
  })

  it('provides manual copy when clipboard access fails', async () => {
    mockClipboard(
      vi.fn().mockRejectedValue(new Error('denied')),
    )

    render(<GitHubTaskReference taskId={taskId} />)

    fireEvent.click(
      screen.getByRole('button', { name: 'Copy reference' }),
    )

    expect(await screen.findByRole('alert')).toBeTruthy()

    expect(
      (screen.getByRole('textbox') as HTMLInputElement).value,
    ).toBe(`[task:${taskId}]`)
  })
})
