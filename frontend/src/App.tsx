import { SessionRecoveryPanel } from './components/SessionRecoveryPanel'
import { readSearchTarget } from './lib/search-target'
import { useNavigate } from 'react-router-dom'
import { lazy, Suspense, useEffect } from 'react'
import { ApolloProvider } from '@apollo/client/react'
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom'
import { AuthProvider } from './auth/AuthContext'
import { useAuth } from './auth/useAuth'
import { apolloClient } from './lib/apollo'
import AppLayout from './layouts/AppLayout'
import { Logo } from './components/Logo'

const Tasks = lazy(() => import('./pages/Tasks'))
const Home = lazy(() => import('./pages/Home'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Login = lazy(() => import('./pages/Login'))
const ForgotPassword = lazy(() =>
  import('./pages/PasswordRecovery').then(module => ({
    default: module.ForgotPassword,
  })),
)
const ResetPassword = lazy(() =>
  import('./pages/PasswordRecovery').then(module => ({
    default: module.ResetPassword,
  })),
)
const Register = lazy(() => import('./pages/Register'))
const Projects = lazy(() => import('./pages/Projects'))
const AiPlanner = lazy(() => import('./pages/AiPlanner'))
const Members = lazy(() => import('./pages/Members'))
const AccountSettings = lazy(() => import('./pages/AccountSettings'))
const EmailVerification = lazy(() => import('./pages/EmailVerification'))
const AcceptInvitation = lazy(() => import('./pages/AcceptInvitation'))
const DiscussionInboxAlerts = lazy(() => import('./features/discussions/DiscussionInboxAlerts'))
const Inbox = lazy(() => import('./pages/Inbox'))
const Discussions = lazy(() => import('./pages/Discussions'))
const GitHubCallback = lazy(() => import('./features/github/GitHubCallback'))

function PageLoader() {
  return (
    <main
      className="grid min-h-screen place-items-center bg-[#F6F6F4] text-stone-700"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-4">
        <div
          className="size-9 animate-spin rounded-full border-2 border-stone-200 border-t-teal-700"
          aria-hidden="true"
        />
        <p className="text-[13px] font-light tracking-wide text-stone-400">
          Loading Work-Bench…
        </p>
      </div>
    </main>
  )
}

function DocumentTitle() {
  const { pathname } = useLocation()
  useEffect(() => {
    const titles: Record<string, string> = {
      '/': 'TaskForge — Team Workspace',
      '/dashboard': 'Dashboard | TaskForge',
      '/projects': 'Projects | TaskForge',
      '/tasks': 'Tasks | TaskForge',
      '/inbox': 'Inbox | TaskForge',
      '/discussions': 'Discussions | TaskForge',
      '/members': 'Team | TaskForge',
      '/settings': 'Account settings | TaskForge',
      '/verify-email': 'Verify email | TaskForge',
      '/login': 'Log in | TaskForge',
      '/forgot-password': 'Forgot password | TaskForge',
      '/reset-password': 'Reset password | TaskForge',
      '/register': 'Create account | TaskForge',
      '/accept-invitation': 'Join your team | TaskForge',
    }
    document.title = pathname.startsWith('/projects/') && pathname.endsWith('/ai-planner') && pathname.split('/').length === 5
      ? 'AI Planner | TaskForge'
      : titles[pathname] ?? 'TaskForge'
  }, [pathname])
  return null
}

function NotFound() {
  const { isAuthenticated, isInitializing } = useAuth()
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--app-bg)] px-5 text-[var(--app-text)]">
      <section className="w-full max-w-md text-center">
        <Link to="/" className="mx-auto inline-flex items-center gap-3 rounded-xl px-3 py-2 text-[var(--app-text)] transition hover:bg-[var(--app-surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--app-focus)]">
          <Logo className="size-[68px]" /><span className="text-xl font-bold tracking-tight tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>
        </Link>
        <p className="mt-8 text-xs font-semibold uppercase tracking-[.18em] text-[var(--app-accent)]">
          Error 404
        </p>

        <h1 className="mt-3 text-[32px] font-semibold tracking-tight">
          Page not found
        </h1>

        <p className="mt-3 text-[15px] leading-7 text-[var(--app-muted)]">
          This address does not exist or may have moved. Choose a safe place to continue.
        </p>

        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Link to="/" className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--app-accent)] px-5 text-sm font-semibold text-[var(--app-bg)] transition hover:bg-[var(--app-nav-hover)]">Go to Home</Link>
          {!isInitializing && isAuthenticated && <Link to="/dashboard" className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--app-surface)] px-5 text-sm font-semibold text-[var(--app-text)] shadow-[var(--app-shadow)] transition hover:bg-[var(--app-surface-hover)]">Go to Dashboard</Link>}
        </div>
      </section>
    </main>
  )
}

function ProtectedRoute({
  children,
}: {
  children: React.ReactNode
}) {
  const {
    isAuthenticated,
    isInitializing,
    sessionExpired,
    sessionRecoveryRequired,
    retrySessionRestore,
  } = useAuth()
  const location = useLocation()

  if (isInitializing) {
    return <PageLoader />
  }

  if (!isAuthenticated && sessionRecoveryRequired) {
    return (
      <SessionRecoveryPanel
        retry={retrySessionRestore}
        from={location.pathname + location.search}
      />
    )
  }

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
        state={{
          from: `${location.pathname}${location.search}`,
          message: sessionExpired ? 'Your session has expired. Please log in again.' : undefined,
        }}
      />
    )
  }

  return children
}

function LoginRoute() {
  return <Login />
}

function AppRoutes() {
  const location = useLocation()
  const navigate = useNavigate()

  const target = readSearchTarget(
    (location.state as { searchTarget?: unknown } | null)?.searchTarget,
  )

  function selectionNotice() {
    return (
      <div className="search-selection-notice">
        <span>Opened from workspace search</span>
        <button
          type="button"
          onClick={() => navigate(location.pathname, {
            replace: true,
            state: null,
          })}
        >
          Return to default view
        </button>
      </div>
    )
  }

  return (
    <Suspense fallback={<PageLoader />}>
      <DocumentTitle />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<LoginRoute />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<EmailVerification />} />
        <Route path="/register" element={<Register />} />

        <Route
          path="/accept-invitation"
          element={
            <ProtectedRoute>
              <AcceptInvitation />
            </ProtectedRoute>
          }
        />

        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Dashboard />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/inbox"
          element={
            <ProtectedRoute>
              <AppLayout>
                {/* TF_INBOX_SPLIT_VIEW_50_50_V1 */}
                <div className="tf-inbox-dual">
                  {/* TF_INBOX_PREMIUM_LEFT_V2 */}
                  <div className="tf-inbox-dual-column tf-inbox-dual-activity">
                    <Inbox />
                  </div>
                  <div className="tf-inbox-dual-column tf-inbox-dual-discussions">
                    <DiscussionInboxAlerts />
                  </div>
                </div>
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/discussions"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Discussions />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/projects"
          element={
            <ProtectedRoute>
              <AppLayout>
                {target?.kind === 'projects' && selectionNotice()}
                <Projects
                  key={target?.kind === 'projects' ? location.key : 'default'}
                  searchTarget={target?.kind === 'projects' ? target : undefined}
                />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/projects/:organizationId/:projectId/ai-planner"
          element={
            <ProtectedRoute>
              <AppLayout>
                <AiPlanner />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/tasks"
          element={
            <ProtectedRoute>
              <AppLayout>
                {target?.kind === 'tasks' && selectionNotice()}
                <Tasks
                  key={target?.kind === 'tasks' ? location.key : 'default'}
                  searchTarget={target?.kind === 'tasks' ? target : undefined}
                />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/members"
          element={
            <ProtectedRoute>
              <AppLayout>
                {target?.kind === 'members' && selectionNotice()}
                <Members
                  key={target?.kind === 'members' ? location.key : 'default'}
                  searchTarget={target?.kind === 'members' ? target : undefined}
                />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <AppLayout>
                <AccountSettings />
              </AppLayout>
            </ProtectedRoute>
          }
        />

        <Route path="/github/callback" element={<GitHubCallback />} />

        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}

export default function App() {
  return (
    <ApolloProvider client={apolloClient}>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ApolloProvider>
  )
}
