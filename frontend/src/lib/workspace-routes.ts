export const loadDashboard = () => import('../pages/Dashboard')
export const loadProjects = () => import('../pages/Projects')
export const loadTasks = () => import('../pages/Tasks')
export const loadMembers = () => import('../pages/Members')
export const loadDiscussions = () => import('../pages/Discussions')
export const loadInbox = () => import('../pages/Inbox')
export const loadAccountSettings = () => import('../pages/AccountSettings')
export const loadDiscussionInboxAlerts = () => import('../features/discussions/DiscussionInboxAlerts')

const prefetchers = new Map<string, Array<() => Promise<unknown>>>([
  ['/dashboard', [loadDashboard]],
  ['/projects', [loadProjects]],
  ['/tasks', [loadTasks]],
  ['/members', [loadMembers]],
  ['/discussions', [loadDiscussions]],
  ['/inbox', [loadInbox, loadDiscussionInboxAlerts]],
  ['/settings', [loadAccountSettings]],
])

export function prefetchWorkspaceRoute(path: string): void {
  const connection = (
    navigator as Navigator & {
      connection?: {
        saveData?: boolean
        effectiveType?: string
      }
    }
  ).connection

  if (
    connection?.saveData ||
    ['slow-2g', '2g'].includes(connection?.effectiveType ?? '')
  ) return

  for (const load of prefetchers.get(path) ?? []) {
    void load().catch(() => undefined)
  }
}
