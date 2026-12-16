import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import App from './App'

const taskChunk = vi.hoisted(() => {
  let release!: () => void

  const pending = new Promise<void>(resolve => {
    release = resolve
  })

  return { pending, release }
})

vi.mock('./auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
}))

vi.mock('./auth/useAuth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isInitializing: false,
  }),
}))

vi.mock('./layouts/AppLayout', async () => {
  const { useState } = await import('react')
  const { Link } = await import('react-router-dom')

  return {
    default: function TestLayout({ children }: { children: ReactNode }) {
      const [collapsed, setCollapsed] = useState(false)

      return (
        <div data-testid="workspace-shell">
          <button onClick={() => setCollapsed(value => !value)}>
            {collapsed ? 'Sidebar collapsed' : 'Sidebar expanded'}
          </button>
          <Link to="/tasks">Open tasks</Link>
          {children}
        </div>
      )
    },
  }
})

vi.mock('./pages/Dashboard', () => ({
  default: () => <h1>Dashboard page</h1>,
}))

vi.mock('./pages/Tasks', async () => {
  await taskChunk.pending

  return {
    default: () => <h1>Tasks page</h1>,
  }
})

describe('Persistent workspace navigation', () => {
  it('preserves the application shell and sidebar state across lazy routes', async () => {
    window.history.replaceState(null, '', '/dashboard')

    render(<App />)

    await screen.findByRole('heading', { name: 'Dashboard page' })

    const shell = screen.getByTestId('workspace-shell')

    fireEvent.click(
      screen.getByRole('button', { name: 'Sidebar expanded' }),
    )

    fireEvent.click(
      screen.getByRole('link', { name: 'Open tasks' }),
    )

    try {
      expect(shell).toBeVisible()
      expect(
        screen.getByRole('button', { name: 'Sidebar collapsed' }),
      ).toBeVisible()
    } finally {
      await act(async () => {
        taskChunk.release()
      })
    }

    await screen.findByRole('heading', { name: 'Tasks page' })

    expect(screen.getByTestId('workspace-shell')).toBe(shell)

    expect(
      screen.getByRole('button', { name: 'Sidebar collapsed' }),
    ).toBeVisible()
  })
})
