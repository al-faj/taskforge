import { lazy, Suspense } from 'react'
import type { ComponentProps } from 'react'

const Search = lazy(() => import('./GlobalSearch'))

export default function LazyGlobalSearch(
  props: ComponentProps<typeof Search>,
) {
  return (
    <Suspense fallback={
      <div
        role="status"
        className="fixed right-6 top-20 z-50 rounded-xl bg-[var(--app-surface)] px-5 py-3 text-sm text-[var(--app-text)] shadow-lg"
      >
        Loading search…
      </div>
    }>
      <Search {...props} />
    </Suspense>
  )
}
