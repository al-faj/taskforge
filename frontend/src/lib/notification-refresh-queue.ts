export function createNotificationRefreshQueue(
  refresh: () => Promise<unknown>,
  canRefresh: () => boolean,
) {
  let running = false
  let pending = false
  let disposed = false

  async function drain(): Promise<void> {
    running = true

    try {
      while (pending && !disposed && canRefresh()) {
        pending = false

        try {
          await refresh()
        } catch {
          // Individual queries retain their own error state.
        }
      }
    } finally {
      running = false
    }
  }

  return {
    request(): void {
      if (disposed || !canRefresh()) return

      pending = true

      if (!running) void drain()
    },

    dispose(): void {
      disposed = true
      pending = false
    },
  }
}

export function settleNotificationRefreshBatch(
  batch: PromiseLike<unknown> & {
    results?: readonly unknown[]
  },
) {
  return Promise.allSettled([
    batch,
    ...(batch.results ?? []),
  ])
}
