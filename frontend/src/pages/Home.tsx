import demoAm from '../assets/home-demo-am.jpg'
import demoJr from '../assets/home-demo-jr.jpg'
import demoNk from '../assets/home-demo-nk.jpg'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { Logo } from '../components/Logo'
import { Avatar } from '../components/Avatar'
import { getSessionVersion } from '../lib/auth-tokens'
import { hasAccountEntryHint } from '../lib/account-entry-hint'
import { ThemeToggle } from '../components/ThemeToggle'
import { readTheme, setTheme, type Theme } from '../theme'
import './Home.css'

const features = [
  ['AI Project Planning', 'Turn project goals into structured plans, milestones, and actionable tasks with AI-assisted planning.', '✦'],
  ['Intelligent Project Assistant', 'Find relevant answers and insights from your project knowledge with context-aware AI.', '◎'],
  ['Workflow Automation', 'Automate repetitive actions and task handoffs with configurable workflows.', 'ϟ'],
  ['Project & Sprint Management', 'Organize tasks, track dependencies, manage sprints, and visualize project timelines.', '◫'],
  ['Connected Development', 'Connect GitHub activity with project tasks and keep development progress in context.', '⌁'],
  ['Team Collaboration', 'Coordinate responsibilities, manage approvals, and keep teams aligned with shared updates.', '⊞'],
]

function Brand({ onClick, footer = false }: { onClick?: () => void, footer?: boolean }) {
  return <Link to="/" onClick={onClick} className={`home-brand${footer ? ' home-brand--footer' : ''}`} aria-label="TaskForge home">
    <span className="home-brand-mark"><Logo className="home-brand-bee" /></span>
    <span className="home-brand-name tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>
  </Link>
}

function MenuIcon({ open }: { open: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="home-menu-icon"><path d={open ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} /></svg>
}

function HomeAccount({ user, busy, onLogout }: {
  user: { id: string; name: string; email: string }
  busy: boolean
  onLogout: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !area.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return <div className="home-account" ref={area}>
    <button ref={trigger} type="button" className="home-account-trigger" aria-label="Account options" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Avatar userId={user.id} name={user.name} className="home-account-avatar" />
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && <div className="home-account-panel">
      <div className="home-account-identity"><strong>{user.name}</strong><span>{user.email}</span></div>
      <Link to="/dashboard" onClick={() => setOpen(false)}>Dashboard</Link>
      <Link to="/settings" onClick={() => setOpen(false)}>Account settings</Link>
      <button data-tf-logout="true" type="button" disabled={busy} onClick={() => void onLogout()}>{busy ? 'Signing out…' : 'Log out'}</button>
    </div>}
  </div>
}

const MOBILE_NAV_QUERY = '(max-width: 960px)'

function subscribeMobileNavigation(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {}
  const media = window.matchMedia(MOBILE_NAV_QUERY)
  media.addEventListener?.('change', onChange)
  return () => media.removeEventListener?.('change', onChange)
}

function isMobileNavigation() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(MOBILE_NAV_QUERY).matches
}

export default function Home() {
  const isMobile = useSyncExternalStore(subscribeMobileNavigation, isMobileNavigation, () => false)
  const { user, isAuthenticated, isInitializing, logout } = useAuth()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const homeMenu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen || !isMobile) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.tf-home-menu-backdrop')) return
      if (event.target instanceof Node && !homeMenu.current?.contains(event.target) && !menuTrigger.current?.contains(event.target)) setMenuOpen(false)
    }
    const trigger = menuTrigger.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    homeMenu.current?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setMenuOpen(false); return }
      if (event.key !== 'Tab' || !homeMenu.current) return
      const headerControls = Array.from(trigger?.closest('nav')?.querySelectorAll<HTMLElement>('.home-auth-entry, .home-theme-toggle, .home-menu-button') ?? [])
      const controls = [...headerControls, ...Array.from(homeMenu.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)'))]
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!first || !last) { event.preventDefault(); return }
      const active = document.activeElement
      if (!controls.includes(active as HTMLElement) || active === homeMenu.current || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus()
      }
    }
    const media = typeof window.matchMedia === 'function' ? window.matchMedia(MOBILE_NAV_QUERY) : null
    const resized = () => { if (media && !media.matches) setMenuOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    media?.addEventListener?.('change', resized)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      media?.removeEventListener?.('change', resized)
      document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [menuOpen, isMobile])
  const [theme, updateTheme] = useState<Theme>(readTheme)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const logoutInFlight = useRef(false)
  const returning = isMobile && hasAccountEntryHint()
  const guestDestination = returning ? '/login' : '/register'
  const guestLabel = returning ? 'Sign in' : 'Sign up'
  const destination = isAuthenticated ? '/dashboard' : guestDestination
  const closeMenu = () => setMenuOpen(false)
  const toggleTheme = () => { const next = theme === 'light' ? 'dark' : 'light'; setTheme(next); updateTheme(next) }
  const handleLogout = async () => {
    if (logoutInFlight.current) return
    logoutInFlight.current = true
    setLogoutError('')
    setIsLoggingOut(true)
    try { await logout(); navigate('/', { replace: true }) }
    catch { setLogoutError('Unable to sign out. Please try again.') }
    finally { logoutInFlight.current = false; setIsLoggingOut(false) }
  }

  return <div className="home-page">
    <header className="home-navbar">
      <nav aria-label="Main navigation" className="home-nav-shell">
        <Brand onClick={closeMenu} />
        <div className="home-nav-links">
          <Link to="/" className="home-nav-link is-current">Home</Link>
          <a href="#features" className="home-nav-link">Product</a>
          <a href="#about" className="home-nav-link">Why TaskForge</a>
        </div>
        <div className="home-nav-actions">
          {!isMobile && <ThemeToggle theme={theme} onToggle={toggleTheme} className="home-theme-toggle" />}
          {isInitializing ? <span className="home-auth-loading" aria-live="polite">Loading account…</span> : isAuthenticated ? <><Link to="/dashboard" className={isMobile ? "home-login home-auth-entry" : "home-login"}>Dashboard</Link>{user ? <HomeAccount key={`${user.id}:${getSessionVersion()}`} user={user} busy={isLoggingOut} onLogout={handleLogout} /> : <button data-tf-logout="true" type="button" onClick={handleLogout} disabled={isLoggingOut} className="home-logout">{isLoggingOut ? 'Signing out…' : 'Log out'}</button>}</> : isMobile ? <Link to={guestDestination} onClick={closeMenu} className="home-auth-entry tf-home-guest-entry"><span className="tf-home-guest-pill">{guestLabel}</span></Link> : <><Link to="/login" className="home-login">Log in</Link><Link to="/register" className="home-nav-cta">Create account <span>→</span></Link></>}
        </div>
        {isMobile && <button ref={menuTrigger} type="button" onClick={() => setMenuOpen(value => !value)} aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls={menuOpen ? "tf-home-mobile-menu" : undefined} className="home-menu-button"><MenuIcon open={false} /></button>}
      </nav>
    </header>
    {isMobile && menuOpen && <div className="tf-home-drawer-layer">
      <button type="button" tabIndex={-1} className="tf-home-menu-backdrop" aria-label="Dismiss menu backdrop" onClick={closeMenu} />
      <div ref={homeMenu} id="tf-home-mobile-menu" className="home-mobile-menu" role="dialog" aria-label="Mobile navigation" tabIndex={-1}>
        <div className="tf-home-drawer-top">
          <button type="button" className="tf-home-drawer-accessible-close" onClick={closeMenu}>Close menu</button>
        </div>
        <Link to="/" onClick={closeMenu} className="home-nav-link is-current">Home</Link>
        <a href="#features" onClick={closeMenu} className="home-nav-link">Product</a>
        <a href="#about" onClick={closeMenu} className="home-nav-link">Why TaskForge</a>
        <nav className="tf-home-mobile-explore" aria-label="Explore product features">
          <h2>Explore features</h2>
          <div className="tf-home-mobile-feature-links">
            <a href="#feature-1" onClick={closeMenu}>AI project planning</a>
            <a href="#feature-2" onClick={closeMenu}>Project assistant</a>
            <a href="#feature-3" onClick={closeMenu}>Workflow automation</a>
            <a href="#feature-4" onClick={closeMenu}>Projects &amp; sprints</a>
            <a href="#feature-5" onClick={closeMenu}>GitHub integration</a>
            <a href="#feature-6" onClick={closeMenu}>Team collaboration</a>
          </div>
        </nav>
        <div className="tf-home-mobile-appearance">
          <span>Appearance</span>
          <ThemeToggle theme={theme} onToggle={toggleTheme} className="tf-home-menu-theme-toggle" />
        </div>
        {!isInitializing && isAuthenticated && <div className="home-mobile-actions"> <><Link to="/dashboard" onClick={closeMenu} className="home-nav-cta">Dashboard</Link>{user && <Link to="/settings" onClick={closeMenu} className="home-mobile-account"><Avatar userId={user.id} name={user.name} className="home-account-avatar" /> Account settings</Link>}<button data-tf-logout="true" type="button" onClick={handleLogout} disabled={isLoggingOut} className="home-logout">{isLoggingOut ? 'Signing out…' : 'Log out'}</button></></div>}
      </div>
    </div>}
    {logoutError && <p className="home-logout-error" role="alert">{logoutError}</p>}

    <main>
      <section className="home-hero" aria-labelledby="hero-title">
        <div className="home-hero-grid">
          <div className="home-hero-copy">
            <p className="home-eyebrow home-hero-badge">

              The intelligent workspace
            </p>
            <div className="home-hero-title-row"><HomeHeroHeading /></div>
            <p className="home-hero-description">Plan with AI, automate recurring work, and keep projects, knowledge, and teams in sync</p>
            <div className="home-hero-actions"><Link to={destination} className="home-primary-cta">{isAuthenticated ? 'Go to dashboard' : returning ? 'Sign in to your workspace' : 'Start your workspace'} <span>→</span></Link><a href="#features" className="home-secondary-cta">Explore the product <span>↓</span></a></div>
            <div className="home-proof"><span><b>✓</b> Clear ownership</span><span><b>✓</b> Built for teams</span><span><b>✓</b> Progress in context</span></div>
          </div>
          <ProductPreview />
        </div>
      </section>

      <section id="features" className="home-features" aria-labelledby="features-title">
        <div className="home-section-heading"><p className="home-eyebrow"><span />Built for modern teams</p><h2 id="features-title">A clearer system for<br /><em>ambitious teams.</em></h2><p>Bring planning, execution, automation, and collaboration together in one connected workspace.</p></div>
        <div className="home-feature-grid">{features.map(([title, description, symbol], index) => <button key={title} type="button" onClick={() => navigate(isAuthenticated ? '/dashboard' : '/login')} id={`feature-${index + 1}`} className="home-feature-card"><span className="home-feature-number">0{index + 1}</span><span className="home-feature-symbol">{symbol}</span><h3>{title}</h3><p>{description}</p><span className="home-feature-arrow">Explore <b>→</b></span></button>)}</div>
      </section>

      <section id="about" className="home-statement" aria-labelledby="statement-title"><div className="home-statement-inner"><p className="home-eyebrow"><span />From strategy to execution</p><h2 id="statement-title">Your work has a rhythm.<br /><em>Give it a place to flow.</em></h2><div><p>Give your team the clarity to plan effectively, the intelligence to automate routine work, and the visibility to deliver with confidence.</p><Link to={destination} className="home-primary-cta">{isAuthenticated ? 'Open dashboard' : returning ? 'Sign in to your workspace' : 'Create your account'} <span>→</span></Link></div></div></section>
    </main>
    <footer className="home-footer">
      <div className="home-footer-top">
        <div className="home-footer-brand">
          <Brand footer />
          <p>AI-assisted project planning, workflow automation, and connected teamwork in one workspace.</p>
          <span className="home-footer-tagline">Plan with clarity. Deliver with confidence.</span>
        </div>
        <nav aria-label="Footer navigation" className="home-footer-links">
          <div className="home-footer-group">
            <h3>Product</h3>
            <a href="#features">Product overview</a>
            <a href="#feature-1">AI project planning</a>
            <a href="#feature-2">Project assistant</a>
            <a href="#feature-3">Workflow automation</a>
          </div>
          <div className="home-footer-group">
            <h3>Workspace</h3>
            <a href="#feature-4">Projects &amp; sprints</a>
            <a href="#feature-5">GitHub integration</a>
            <a href="#feature-6">Team collaboration</a>
          </div>
          <div className="home-footer-group">
            <h3>TaskForge</h3>
            <a href="#about">Why TaskForge</a>
            {isInitializing ? null : isAuthenticated ? (
              <Link to="/dashboard">Dashboard</Link>
            ) : (
              isMobile ? <Link to={guestDestination}>{guestLabel}</Link> : <><Link to="/login">Log in</Link><Link to="/register">Create account</Link></>
            )}
          </div>
        </nav>
      </div>
      <div className="home-footer-bottom">
        <span>© {new Date().getFullYear()} TaskForge. All rights reserved.</span>
        <span>Intelligent work. Connected teams.</span>
      </div>
    </footer>
  </div>
}


const previewLanes = [
  [
    ['DESIGN', 'Refine product experience', 'AM', 'Today', '◇'],
    ['RESEARCH', 'Collect user insights', 'JR', 'Friday', '◎'],
    ['AI PLANNING', 'Generate project roadmap', 'AI', 'AI assisted', '✦'],
    ['KNOWLEDGE', 'Find project answers', 'AI', 'AI assisted', '⌘'],
  ],
  [
    ['DEVELOPMENT', 'Build core features', 'NK', 'In progress', '↗'],
    ['AUTOMATION', 'Automate task assignments', 'WF', 'Workflow', 'ϟ'],
    ['INTEGRATION', 'Review linked commits', 'GH', 'GitHub', '⌁'],
    ['REVIEW', 'Validate release readiness', 'AM', 'Review', '✓'],
  ],
]


const previewPortraits: Record<string, string> = {
  AM: demoAm,
  JR: demoJr,
  NK: demoNk,
}

function PreviewAvatarContent({ owner }: { owner: string }) {
  const portrait = previewPortraits[owner]

  if (portrait) {
    return (
      <>
        {owner}
        <img
          className="home-demo-portrait"
          src={portrait}
          alt=""
          width={32}
          height={32}
          decoding="async"
          onError={event => {
            event.currentTarget.hidden = true
          }}
        />
      </>
    )
  }

  if (owner === 'AI') {
    return <span className="home-demo-agent-symbol">✦</span>
  }

  if (owner === 'WF') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z" />
      </svg>
    )
  }

  if (owner === 'GH') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 1.72 2.63 1.22 3.27.93.1-.73.39-1.22.71-1.5-2.5-.28-5.12-1.25-5.12-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.09 1.15a10.75 10.75 0 0 1 5.62 0c2.15-1.45 3.09-1.15 3.09-1.15.61 1.55.23 2.7.12 2.98.72.79 1.15 1.79 1.15 3.02 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.03.76 2.08v3.11c0 .3.2.65.77.54A11.25 11.25 0 0 0 12 .75Z" />
      </svg>
    )
  }

  return <>{owner}</>
}

function ProductPreview() {
  const [paused, setPaused] = useState(false)

  return (
    <div
      className="home-preview"
      role="group"
      aria-label="Illustrative TaskForge workspace preview"
      data-paused={paused}
    >
      <div className="home-preview-top">
        <div>
          <span className="home-preview-kicker">
            TaskForge · Product preview
          </span>
          <strong>Product launch</strong>
        </div>
        <span className="home-preview-live">In progress</span>
      </div>

      <div className="home-preview-meta">
        <span>Demo workspace</span>
        <span>8 tasks</span>
        <span className="home-avatar-stack">
          {[
                  ['AM', 'JR', 'NK'],
                  ['JR', 'NK', 'AM'],
                  ['NK', 'AM', 'JR'],
                ].map(owners => (
                  <i
                    key={owners[0]}
                    data-demo-owner={owners[0]}
                    data-demo-rotating="true"
                    aria-hidden="true"
                  >
                    {owners.map(owner => (
                      <span
                        key={owner}
                        className="home-team-portrait-layer"
                      >
                        <PreviewAvatarContent owner={owner} />
                      </span>
                    ))}
                  </i>
                ))}
        </span>
      </div>

      <div className="home-board" aria-hidden="true">
        {previewLanes.map((cards, laneIndex) => (
          <div className="home-board-column" key={laneIndex}>
            <p>
              <span className={
                laneIndex === 0
                  ? 'home-dot home-dot--gold'
                  : 'home-dot home-dot--teal'
              } />
              {laneIndex === 0 ? 'To refine' : 'In motion'}
              <b>{cards.length}</b>
            </p>

            <div className="home-demo-viewport">
              <div className="home-demo-track">
                {[...cards, ...cards.slice(0, 2)].map(
                  ([category, title, owner, status, icon], index) => (
                    <article
                      key={index}
                      className="home-demo-card"
                      data-category={category}
                    >
                      <small>
                        <span className="home-demo-icon">{icon}</span>
                        {category}
                      </small>

                      <strong>{title}</strong>

                      <footer>
                        <span
                          className="home-assignee"
                          data-demo-owner={owner}
                          aria-label={owner}
                        >
                          <PreviewAvatarContent owner={owner} />
                        </span>
                        <span>{status}</span>
                      </footer>
                    </article>
                  )
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="home-preview-foot">
        <div>
          <span>Project health</span>
          <strong>On track</strong>
        </div>

        <div className="home-health">
          <i /><i /><i /><i /><i />
        </div>

        <button
          type="button"
          className="home-demo-pause"
          aria-label={
            paused
              ? 'Play workspace preview'
              : 'Pause workspace preview'
          }
          onClick={() => setPaused(value => !value)}
        >
          {paused ? '▷' : 'Ⅱ'}
        </button>
      </div>
    </div>
  )
}

export function HomeHeroHeading() {
  return (
    <h1 id="hero-title" className="home-static-headline">
      Ship projects faster with AI that keeps your team in sync
    </h1>
  )
}
