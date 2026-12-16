import { describe, expect, it, vi } from 'vitest'
import { createNotificationRefreshQueue, settleNotificationRefreshBatch } from './notification-refresh-queue'

function deferred() {
  let resolve!: () => void
  let reject!: (reason: Error) => void

  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

describe('Notification refresh queue', () => {
  it('coalesces rapid events into one follow-up refresh', async () => {
    const first = deferred()
    const refresh = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(undefined)

    const queue = createNotificationRefreshQueue(refresh, () => true)

    queue.request()

    for (let i = 0; i < 20; i++) queue.request()

    expect(refresh).toHaveBeenCalledTimes(1)

    first.resolve()

    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    queue.dispose()
  })

  it('continues processing after a failed refresh', async () => {
    const first = deferred()
    const refresh = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(undefined)

    const queue = createNotificationRefreshQueue(refresh, () => true)

    queue.request()
    queue.request()

    first.reject(new Error('Network unavailable'))

    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(2)
    })

    queue.dispose()
  })

  it('discards pending refreshes after disposal', async () => {
    const first = deferred()
    const refresh = vi.fn(() => first.promise)

    const queue = createNotificationRefreshQueue(refresh, () => true)

    queue.request()
    queue.request()
    queue.dispose()

    first.resolve()
    await first.promise
    await Promise.resolve()

    queue.request()

    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('blocks refreshes after the session changes', async () => {
    const first = deferred()
    const refresh = vi.fn(() => first.promise)

    let authorized = true

    const queue = createNotificationRefreshQueue(
      refresh,
      () => authorized,
    )

    queue.request()
    queue.request()

    authorized = false
    first.resolve()

    await first.promise
    await Promise.resolve()

    queue.request()

    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

it('waits for remaining refetches after a partial failure', async () => {
  const first = deferred()
  const second = deferred()

  const batch = Object.assign(
    Promise.all([first.promise, second.promise]),
    { results: [first.promise, second.promise] },
  )

  const completed = vi.fn()
  const operation = settleNotificationRefreshBatch(batch).then(completed)

  first.reject(new Error('First query failed'))

  await Promise.resolve()
  await Promise.resolve()

  expect(completed).not.toHaveBeenCalled()

  second.resolve()
  await operation

  expect(completed).toHaveBeenCalledOnce()
})
