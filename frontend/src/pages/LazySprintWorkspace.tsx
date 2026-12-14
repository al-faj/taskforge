import { lazy, Suspense } from 'react'
import type { ComponentProps } from 'react'

const Workspace = lazy(() => import('./SprintWorkspace'))

export default function LazySprintWorkspace(
  props: ComponentProps<typeof Workspace>,
) {
  return (
    <Suspense fallback={
      <div
        role="status"
        className="rounded-xl bg-[var(--app-surface)] p-6 text-sm text-[var(--app-muted)]"
      >
        Loading sprint workspace…
      </div>
    }>
      <Workspace {...props} />
    </Suspense>
  )
}
