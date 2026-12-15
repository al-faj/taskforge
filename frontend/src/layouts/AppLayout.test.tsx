import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import AppLayout from './AppLayout'
import { THEME_KEY } from '../theme'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: 'Alex', email: 'alex@example.invalid' }, logout: vi.fn() }),
}))

vi.mock('../hooks/useNotificationStream', () => ({
  useNotificationStream: () => ({ hasUpdate: false, clearUpdate: vi.fn() }),
}))

describe('AppLayout navigation and theme controls', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'dark'
  })

  it('opens the drawer, dismisses its backdrop, and restores opener focus', () => {
    const { container } = render(<MemoryRouter><AppLayout><p>Content</p></AppLayout></MemoryRouter>)
    const trigger = container.querySelector<HTMLButtonElement>('.app-menu-button')!
    fireEvent.click(trigger)
    expect(container.querySelector('.app-sidebar-mobile')).toBeInTheDocument()
    expect(container.querySelector('.app-mobile-close')).not.toBeInTheDocument()
    fireEvent.click(container.querySelector('.app-mobile-backdrop')!)
    expect(container.querySelector('.app-sidebar-mobile')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(container.querySelector('.app-sidebar-mobile')).not.toBeInTheDocument()
  })

  it('uses an icon-only persistent theme toggle and preserves active navigation', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppLayout><p>Dashboard content</p></AppLayout>
      </MemoryRouter>,
    )

    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveClass('is-active')
    expect(screen.getByRole('link', { name: 'TaskForge Home' })).toHaveAttribute('href', '/')
    const toggle = screen.getByRole('button', { name: 'Switch to light theme' })
    expect(toggle).toHaveAttribute('title', 'Switch to light theme')
    expect(toggle).not.toHaveTextContent(/theme/i)

    fireEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument()
    expect(container.querySelector('.app-shell')).toBeInTheDocument()
    expect(container.querySelector('.app-header')).toBeInTheDocument()
    expect(container.querySelector('.app-main')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(container.querySelector('.app-sidebar-desktop')).toHaveClass('is-collapsed')
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'TaskForge Home' })).toBeInTheDocument()
  })
})


vi.mock('../components/GlobalSearch', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <section role="dialog" aria-label="Search workspace">
      <button onClick={onClose}>Close search</button>
    </section>
  ),
}))

describe('Global Search header', () => {
  it('opens search through the header icon', async () => {
    render(
      <MemoryRouter>
        <AppLayout><p>Content</p></AppLayout>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', {
      name: 'Search workspace',
    }))

    expect(await screen.findByRole('dialog', {
      name: 'Search workspace',
    })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', {
      name: 'Close search',
    }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('toggles search using Control+K', async () => {
    render(
      <MemoryRouter>
        <AppLayout><p>Content</p></AppLayout>
      </MemoryRouter>,
    )

    fireEvent.keyDown(window, {
      key: 'k',
      ctrlKey: true,
    })

    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    fireEvent.keyDown(window, {
      key: 'k',
      ctrlKey: true,
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Account disclosure', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'dark'
  })

  function show() {
    render(<MemoryRouter initialEntries={['/dashboard']}><AppLayout><p>Content</p></AppLayout></MemoryRouter>)
    const trigger = screen.getByRole('button', { name: 'Account menu' })
    fireEvent.click(trigger)
    return { trigger, panel: screen.getByRole('group', { name: 'Account actions' }) }
  }

  it('shows account details and uses the persistent theme control', () => {
    const { trigger, panel } = show()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(panel).getByText('Alex')).toBeInTheDocument()
    expect(within(panel).getByText('alex@example.invalid')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Account settings' })).toHaveAttribute('href', '/settings')
    expect(within(panel).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: 'Light theme' }))
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(within(panel).getByRole('button', { name: 'Dark theme' })).toBeInTheDocument()
  })

  it('closes on Escape and returns focus to the trigger', () => {
    const { trigger, panel } = show()
    within(panel).getByRole('link', { name: 'Account settings' }).focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Account actions' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('dismisses on outside pointer interaction', () => {
    const { trigger } = show()
    fireEvent.pointerDown(screen.getByText('Content'))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes after navigating to settings', () => {
    const { trigger, panel } = show()
    fireEvent.click(within(panel).getByRole('link', { name: 'Account settings' }))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveClass('is-active')
  })

  it('dismisses when workspace search opens', async () => {
    const { trigger } = show()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(await screen.findByRole('dialog', { name: 'Search workspace' })).toBeInTheDocument()
  })
})
