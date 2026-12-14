import { lazy, Suspense } from 'react'
import type { ComponentProps } from 'react'

const Panel = lazy(() =>
  import('./TaskDetailsPanel').then(module => ({
    default: module.TaskDetailsPanel,
  })),
)

export function TaskDetailsPanel(
  props: ComponentProps<typeof Panel>,
) {
  return (
    <Suspense fallback={
      <div
        role="status"
        className="fixed right-6 top-20 z-50 rounded-xl bg-[var(--app-surface)] px-5 py-3 text-sm text-[var(--app-text)] shadow-lg"
      >
        Loading task details…
      </div>
    }>
      <Panel {...props} />
    </Suspense>
  )
}
