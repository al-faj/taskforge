import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { within, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Home from './Home'
import { THEME_KEY } from '../theme'
import { ACCOUNT_ENTRY_HINT_KEY } from '../lib/account-entry-hint'

const auth = vi.hoisted(() => ({
  user: null as { id: string; name: string; email: string } | null,
  isAuthenticated: false,
  isInitializing: false,
  logout: vi.fn(),
}))

vi.mock('../auth/useAuth', () => ({ useAuth: () => auth }))

function setMobileViewport(matches: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
    matches: media === '(max-width: 960px)' && matches,
    media, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })))
}

describe('Home navigation', () => {
  beforeEach(() => {
    setMobileViewport(false)
    localStorage.clear()
    document.documentElement.dataset.theme = 'dark'
    auth.user = null
    auth.isAuthenticated = false
    auth.isInitializing = false
    auth.logout.mockReset()
  })

  afterEach(() => { vi.unstubAllGlobals() })

  it('can pause and resume the illustrative workspace animation', () => {
    render(<MemoryRouter><Home /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', {
      name: 'Pause workspace preview',
    }))
    fireEvent.click(screen.getByRole('button', {
      name: 'Play workspace preview',
    }))
    expect(screen.getByRole('button', {
      name: 'Pause workspace preview',
    })).toBeInTheDocument()
  })

  it('shows only Sign up in the navbar on an unrecognized browser', () => {
    setMobileViewport(true)
    render(<MemoryRouter><Home /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(nav.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/register')
    expect(nav.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument()
    fireEvent.click(nav.getByRole('button', { name: 'Open menu' }))
    expect(within(screen.getByRole('dialog', { name: 'Mobile navigation' })).queryByRole('link', { name: /Sign up|Sign in/ })).not.toBeInTheDocument()
  })

  it('shows only Sign in for a remembered browser, including the hero destination', () => {
    setMobileViewport(true)
    localStorage.setItem(ACCOUNT_ENTRY_HINT_KEY, '1')
    render(<MemoryRouter><Home /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(nav.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
    expect(nav.queryByRole('link', { name: 'Sign up' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: /Sign in to your workspace/ }).every(link => link.getAttribute('href') === '/login')).toBe(true)
  })

  it('keeps landing sections and account calls to action available', () => {
    setMobileViewport(true)
    render(<MemoryRouter><Home /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ship projects faster with AI that keeps your team in sync')
    expect(screen.getByRole('link', { name: /Start your workspace/ })).toHaveAttribute('href', '/register')
    expect(screen.getAllByRole('link', { name: 'Product' })[0]).toHaveAttribute('href', '#features')
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: 'Close menu' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('uses a separate navigation panel with no visible close icon and accessible dismissal', () => {
    setMobileViewport(true)
    render(<MemoryRouter><Home /></MemoryRouter>)
    const trigger = screen.getByRole('button', { name: 'Open menu' })
    const originalOverflow = document.body.style.overflow
    fireEvent.click(trigger)
    const drawer = screen.getByRole('dialog', { name: 'Mobile navigation' })
    expect(screen.getByRole('banner')).not.toContainElement(drawer)
    expect(drawer.querySelector('.tf-home-drawer-top svg')).toBeNull()
    expect(drawer.querySelector('.tf-home-drawer-toggle')).toBeNull()
    expect(drawer.querySelector('.tf-home-drawer-caption')).toBeNull()
    expect(drawer).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent.click(drawer)
    expect(drawer).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss menu backdrop' }))
    expect(drawer).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(document.body.style.overflow).toBe(originalOverflow)
    fireEvent.click(trigger)
    const reopenedDrawer = screen.getByRole('dialog', { name: 'Mobile navigation' })
    const accessibleClose = reopenedDrawer.querySelector('.tf-home-drawer-accessible-close')
    expect(accessibleClose).toHaveTextContent('Close menu')
    fireEvent.click(accessibleClose!)
    expect(screen.queryByRole('dialog', { name: 'Mobile navigation' })).not.toBeInTheDocument()
  })

  it('dismisses mobile navigation on outside tap and Escape', () => {
    setMobileViewport(true)
    render(<MemoryRouter><Home /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.pointerDown(screen.getByRole('main'))
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveFocus()
  })

  it('uses a sticky navigation surface that matches the page background', () => {
    const { container } = render(<MemoryRouter><Home /></MemoryRouter>)
    const page = container.querySelector('.home-page')
    const header = screen.getByRole('banner')

    expect(page).toHaveClass('home-page')
    expect(header).toHaveClass('home-navbar')
    expect(header.className).not.toMatch(/backdrop|shadow/)
    expect(container.querySelector('.home-hero')).toBeInTheDocument()
    expect(container.querySelector('.home-hero-grid')).toBeInTheDocument()
  })

  it('restores the original desktop login, registration and theme controls even on a remembered browser', () => {
    localStorage.setItem(ACCOUNT_ENTRY_HINT_KEY, '1')
    render(<MemoryRouter><Home /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(nav.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    expect(nav.getByRole('link', { name: /Create account/ })).toHaveAttribute('href', '/register')
    expect(nav.queryByRole('button', { name: 'Open menu' })).not.toBeInTheDocument()
    expect(nav.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument()
  })

  it('places the mobile theme switch inside the menu and persists changes without closing it', () => {
    setMobileViewport(true)
    render(<MemoryRouter><Home /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(nav.queryByRole('button', { name: /Switch to .* theme/ })).not.toBeInTheDocument()
    fireEvent.click(nav.getByRole('button', { name: 'Open menu' }))
    const panel = within(screen.getByRole('dialog', { name: 'Mobile navigation' }))
    expect(panel.getByText('Appearance')).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: 'Switch to light theme' }))
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(panel.getByRole('button', { name: 'Switch to dark theme' }))
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
    expect(panel.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument()
  })

  it('offers six mobile feature shortcuts to real landing sections and closes on selection', () => {
    setMobileViewport(true)
    const { container } = render(<MemoryRouter><Home /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const menu = within(screen.getByRole('dialog', { name: 'Mobile navigation' }))
    const features = within(menu.getByRole('navigation', { name: 'Explore product features' }))
    const links = features.getAllByRole('link')
    expect(links).toHaveLength(6)
    links.forEach((link, index) => {
      expect(link).toHaveAttribute('href', `#feature-${index + 1}`)
      expect(container.querySelector(`#feature-${index + 1}`)).toBeInTheDocument()
    })
    fireEvent.click(features.getByRole('link', { name: 'Team collaboration' }))
    expect(screen.queryByRole('dialog', { name: 'Mobile navigation' })).not.toBeInTheDocument()
  })

  it('does not add the mobile feature shortcut menu to desktop navigation', () => {
    render(<MemoryRouter><Home /></MemoryRouter>)
    expect(screen.queryByRole('navigation', { name: 'Explore product features' })).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument()
  })

  it('persists theme changes from the icon-only navbar control', () => {
    render(<MemoryRouter><Home /></MemoryRouter>)
    const toggle = screen.getByRole('button', { name: 'Switch to light theme' })
    expect(toggle).not.toHaveTextContent(/theme/i)
    fireEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument()
  })

  it('shows dashboard, logout, and dashboard CTAs for an authenticated user', () => {
    auth.isAuthenticated = true
    const { container } = render(<MemoryRouter><Home /></MemoryRouter>)
    expect(screen.getAllByRole('link', { name: 'Dashboard' })[0]).toHaveAttribute('href', '/dashboard')
    expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Go to dashboard/ })).toHaveAttribute('href', '/dashboard')
    expect(container.querySelector('.home-nav-actions a[href="/login"]')).not.toBeInTheDocument()
  })

  it('opens and dismisses the authenticated account disclosure', () => {
    auth.isAuthenticated = true
    auth.user = { id: 'user-1', name: 'Alex', email: 'alex@example.test' }
    render(<MemoryRouter><Home /></MemoryRouter>)
    const trigger = screen.getByRole('button', { name: 'Account options' })
    expect(screen.queryByText('alex@example.test')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('alex@example.test')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveAttribute('href', '/settings')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  })

  it('does not show guest actions while authentication is restoring and logs out once', async () => {
    auth.isInitializing = true
    const { rerender, container } = render(<MemoryRouter><Home /></MemoryRouter>)
    expect(screen.getByText('Loading account…')).toBeInTheDocument()
    expect(container.querySelector('.home-nav-actions a[href="/login"]')).not.toBeInTheDocument()
    auth.isInitializing = false
    auth.isAuthenticated = true
    let finishLogout: (() => void) | undefined
    auth.logout.mockImplementation(() => new Promise<void>((resolve) => { finishLogout = () => { auth.isAuthenticated = false; resolve() } }))
    rerender(<MemoryRouter><Home /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Signing out…' }))
    expect(auth.logout).toHaveBeenCalledTimes(1)
    finishLogout?.()
    await waitFor(() => expect(auth.logout).toHaveBeenCalledTimes(1))
  })
})
