import { prefetchWorkspaceRoute } from '../lib/workspace-routes'
import { readSearchTarget } from '../lib/search-target'
import { getSessionVersion } from '../lib/auth-tokens'
import GlobalSearch from '../components/LazyGlobalSearch'
import '../components/GlobalSearch.css'
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { BellIcon, ChevronDownIcon, MoonIcon, SunIcon, DashboardIcon, FolderIcon, InboxIcon, ListIcon, LogOutIcon, MenuIcon, UsersIcon } from '../components/icons'
import { Logo } from '../components/Logo'
import { Avatar } from '../components/Avatar'
import { ThemeToggle } from '../components/ThemeToggle'
import { useNotificationStream } from '../hooks/useNotificationStream'
import { readTheme, setTheme, type Theme } from '../theme'
import './AppLayout.css'

// Touch browsers can defer :active until the tap completes.
function updateHeaderTouchPress(event: ReactPointerEvent<HTMLButtonElement | HTMLAnchorElement>) {
  if (event.pointerType === 'touch' && event.isPrimary) {
    event.currentTarget.toggleAttribute('data-touch-pressed', event.type === 'pointerdown')
  }
}

const headerTouchFeedback = {
  onPointerDown: updateHeaderTouchPress,
  onPointerUp: updateHeaderTouchPress,
  onPointerCancel: updateHeaderTouchPress,
  onLostPointerCapture: updateHeaderTouchPress,
}

function SettingsIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function DiscussionIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 11.4c0 4.1-3.5 7.4-8 7.4-1.15 0-2.3-.2-3.3-.57L4 20l1.4-4A7.1 7.1 0 0 1 4 11.4C4 7.3 7.5 4 12 4s8 3.3 8 7.4Z" />
      <path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01" strokeWidth="2.4" />
    </svg>
  )
}

const navigation = [
  { label: 'Workspace', items: [{ label: 'Dashboard', to: '/dashboard', icon: DashboardIcon }, { label: 'Inbox', to: '/inbox', icon: InboxIcon }] },
  { label: 'Manage', items: [{ label: 'Projects', to: '/projects', icon: FolderIcon }, { label: 'Tasks', to: '/tasks', icon: ListIcon }, { label: 'Team', to: '/members', icon: UsersIcon }, { label: 'Discussions', to: '/discussions', icon: DiscussionIcon }, { label: 'Settings', to: '/settings', icon: SettingsIcon }] },
]

export default function AppLayout({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [openSearchScope, setOpenSearchScope] =
    useState<string | null>(null)
  const [openAccountScope, setOpenAccountScope] = useState<string | null>(null)
  const accountArea = useRef<HTMLDivElement>(null)
  const accountButton = useRef<HTMLButtonElement>(null)
  const [theme, updateTheme] = useState<Theme>(readTheme)
  const menuButton = useRef<HTMLButtonElement>(null)
  const mobileSidebar = useRef<HTMLElement>(null)
  const headerRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const header = headerRef.current
    const workspace = header?.parentElement
    if (!header || !workspace) return
    const measure = () => {
      const height = header.getBoundingClientRect().height
      if (height > 0) workspace.style.setProperty('--tf-header-height', `${height}px`)
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(header)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      workspace.style.removeProperty('--tf-header-height')
    }
  }, [])
  const { user, logout } = useAuth()
  const { hasUpdate, clearUpdate } = useNotificationStream()
  const location = useLocation()
  const navigate = useNavigate()

  const searchScope = user?.id
    ? `${user.id}:${getSessionVersion()}:${location.key}`
    : null

  const searchOpen =
    searchScope !== null && searchScope === openSearchScope

  const accountOpen = searchScope !== null && searchScope === openAccountScope && !searchOpen && !mobileOpen

  useEffect(() => {
    if (!accountOpen) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !accountArea.current?.contains(event.target)) {
        setOpenAccountScope(null)
      }
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpenAccountScope(null)
      accountButton.current?.focus()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [accountOpen])

  useEffect(() => {
    if (!searchScope || mobileOpen) return

    function handleSearchShortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault()

        if (event.repeat) return

        setOpenAccountScope(null)
        setOpenSearchScope(current =>
          current === searchScope ? null : searchScope,
        )
      }
    }

    window.addEventListener('keydown', handleSearchShortcut)

    return () => {
      window.removeEventListener('keydown', handleSearchShortcut)
    }
  }, [searchScope, mobileOpen])

  const userName = user?.name ?? 'Account'
  const currentItem = navigation.flatMap(group => group.items).find(item => location.pathname.startsWith(item.to))

  useEffect(() => {
    if (!mobileOpen) return
    const opener = menuButton.current
    mobileSidebar.current?.focus({ preventScroll: true })
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
      if (event.key !== 'Tab') return
      const sidebar = mobileSidebar.current
      const controls = sidebar?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === sidebar)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', handleKey)
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 900px)') : null
    const resized = () => { if (media && !media.matches) setMobileOpen(false) }
    media?.addEventListener?.('change', resized)
    return () => {
      document.removeEventListener('keydown', handleKey)
      media?.removeEventListener?.('change', resized)
      opener?.focus()
    }
  }, [mobileOpen])

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    updateTheme(next)
  }
  const handleLogout = () => { void logout(); navigate('/login', { replace: true }) }

  const sidebarBody = (isCollapsed: boolean, onNavigate?: () => void) => <>
    <div className="app-sidebar-brand">
      <NavLink to="/" onClick={onNavigate} className="app-sidebar-home" aria-label="TaskForge Home" title="TaskForge Home">
        <Logo className="size-16 shrink-0" />
        {!isCollapsed && <span className="app-brand-name tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>}
      </NavLink>

    </div>
    <nav className="app-sidebar-nav" aria-label="Primary navigation">
      {navigation.map(group => <div className="app-nav-group" key={group.label}>
        {!isCollapsed && <p className="app-nav-heading">{group.label}</p>}
        <ul>{group.items.map(item => { const Icon = item.icon; return <li key={item.to}><NavLink to={item.to} onClick={onNavigate} onMouseEnter={() => prefetchWorkspaceRoute(item.to)} onFocus={() => prefetchWorkspaceRoute(item.to)} aria-label={isCollapsed ? item.label : undefined} title={isCollapsed ? item.label : undefined} className={({ isActive }) => `app-nav-link${isActive ? ' is-active' : ''}${isCollapsed ? ' is-collapsed' : ''}`}><Icon className="size-[18px] shrink-0" />{!isCollapsed && <span>{item.label}</span>}</NavLink></li> })}</ul>
      </div>)}
    </nav>
    <div className="app-sidebar-footer">{user && (
      <Avatar
        userId={user.id}
        name={userName}
        className="app-avatar tf-sidebar-profile-avatar"
      />
    )}{!isCollapsed && <div className="app-account"><span>{userName}</span>{user?.email && <small title={user.email}>{user.email}</small>}</div>}<button type="button" onClick={handleLogout} className="app-icon-button" aria-label="Sign out" title="Sign out"><LogOutIcon className="size-[18px]" /></button></div>
  </>

  return <div className="app-shell">
    {searchOpen && user && (
      <GlobalSearch
        key={searchScope}
        userId={user.id}
        onClose={() => setOpenSearchScope(null)}
        onSelect={value => {
          const target = readSearchTarget(value)

          if (!target) return

          setOpenSearchScope(null)

          navigate(`/${target.kind}`, {
            state: { searchTarget: target },
          })
        }}
      />
    )}
    <a className="app-skip-link" href="#main-content">Skip to content</a>
    <aside className={`app-sidebar app-sidebar-desktop${collapsed ? ' is-collapsed' : ''}`}>{sidebarBody(collapsed)}
      <button
        type="button"
        className="app-sidebar-edge-toggle"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!collapsed}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        onClick={() => setCollapsed(value => !value)}
      />
    </aside>
    {mobileOpen && <div className="app-mobile-layer">
      <button type="button" tabIndex={-1} className="app-mobile-backdrop" aria-label="Dismiss navigation backdrop" onClick={() => setMobileOpen(false)} />
      <aside ref={mobileSidebar} id="tf-mobile-navigation" tabIndex={-1} className="app-sidebar app-sidebar-mobile" role="dialog" aria-modal="true" aria-label="Mobile navigation">
        <button type="button" className="tf-mobile-keyboard-dismiss" onClick={() => setMobileOpen(false)}>Close navigation</button>
        {sidebarBody(false, () => setMobileOpen(false))}
      </aside>
    </div>}
    <div className="app-workspace" inert={mobileOpen}><header ref={headerRef} className="app-header">
      <button ref={menuButton} type="button" className="app-icon-button app-menu-button" onClick={() => { setOpenAccountScope(null); setOpenSearchScope(null); setMobileOpen(true) }} aria-label="Open navigation" aria-expanded={mobileOpen} aria-controls={mobileOpen ? "tf-mobile-navigation" : undefined}><MenuIcon className="size-5" /></button>

      <div className="app-page-title"><span>Workspace</span><strong>{location.pathname.endsWith('/ai-planner') ? 'AI Planner' : currentItem?.label ?? 'Dashboard'}</strong></div>
      <div className="app-header-actions">
      <button
        type="button"
        className="app-icon-button"
        aria-label="Search workspace"
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        aria-keyshortcuts="Control+K Meta+K"
        title="Search workspace (Ctrl+K)"
        disabled={!searchScope}
        {...headerTouchFeedback}
        onClick={() => { setOpenAccountScope(null); setOpenSearchScope(searchScope) }}
      >
        <svg
          className="size-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 5 5" />
        </svg>
      </button>
      <ThemeToggle theme={theme} onToggle={toggleTheme} className="app-theme-toggle" />
      <NavLink to="/inbox" onClick={clearUpdate} onMouseEnter={() => prefetchWorkspaceRoute('/inbox')} onFocus={() => prefetchWorkspaceRoute('/inbox')} aria-label={hasUpdate ? 'New notifications' : 'Notifications'} className="app-icon-button app-notifications" {...headerTouchFeedback}>
        <BellIcon className="size-5" />
        {hasUpdate && <span className="app-notification-dot" aria-hidden="true" />}
      </NavLink>{user && (
        <div
          className="app-profile-area"
          ref={accountArea}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setOpenAccountScope(null)
          }}
        >
          <button
            ref={accountButton}
            type="button"
            className="app-header-avatar app-account-avatar-link tf-navbar-profile-link app-profile-trigger"
            aria-label="Account menu"
            aria-expanded={accountOpen}
            aria-controls={accountOpen ? 'app-account-actions' : undefined}
            title="Account menu"
            onClick={() => setOpenAccountScope(current => current === searchScope ? null : searchScope)}
          >
            <Avatar userId={user.id} name={userName} className="app-avatar tf-navbar-profile-avatar" />
            <ChevronDownIcon className="app-profile-chevron size-3.5" />
          </button>
          {accountOpen && (
            <div id="app-account-actions" className="app-profile-panel" role="group" aria-label="Account actions">
              <div className="app-profile-identity">
                <Avatar userId={user.id} name={userName} className="app-avatar app-profile-panel-avatar" />
                <div className="app-profile-copy">
                  <strong>{userName}</strong>
                  {user.email && <span title={user.email}>{user.email}</span>}
                </div>
              </div>
              <div className="app-profile-options">
                <NavLink to="/settings" className="app-profile-option" onClick={() => setOpenAccountScope(null)}>
                  <SettingsIcon className="size-4" />Account settings
                </NavLink>
                <button type="button" className="app-profile-option" onClick={toggleTheme}>
                  {theme === 'dark' ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
                  {theme === 'dark' ? 'Light theme' : 'Dark theme'}
                </button>
              </div>
              <div className="app-profile-options app-profile-signout">
                <button type="button" className="app-profile-option" onClick={() => { setOpenAccountScope(null); handleLogout() }}>
                  <LogOutIcon className="size-4" />Sign out
                </button>
              </div>
            </div>
          )}
        </div>
      )}</div>
    </header><main id="main-content" className="app-main" tabIndex={-1}><div className="app-content">{children}</div></main></div>
  </div>
}
