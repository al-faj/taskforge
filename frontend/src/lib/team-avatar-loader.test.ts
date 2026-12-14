import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
}))

vi.mock('./avatar-api', () => ({
  readAvatar: mocks.read,
}))

describe('team avatar request scheduler', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    mocks.read.mockReset()
    mocks.read.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('paces consecutive image requests', async () => {
    const { readTeamAvatar } = await import('./team-avatar-loader')

    const a = readTeamAvatar(
      'user-a',
      new AbortController().signal,
    )

    const b = readTeamAvatar(
      'user-b',
      new AbortController().signal,
    )

    expect(mocks.read).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(999)

    expect(mocks.read).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)

    expect(mocks.read).toHaveBeenCalledTimes(2)

    await Promise.all([a, b])
  })

  it('rejects already aborted requests', async () => {
    const { readTeamAvatar } = await import('./team-avatar-loader')

    const controller = new AbortController()
    controller.abort()

    await expect(
      readTeamAvatar('user-a', controller.signal),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })

    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('cancels queued requests before network access', async () => {
    const { readTeamAvatar } = await import('./team-avatar-loader')

    await readTeamAvatar(
      'user-a',
      new AbortController().signal,
    )

    const controller = new AbortController()

    const request = readTeamAvatar(
      'user-b',
      controller.signal,
    )

    const rejection = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    })

    controller.abort()

    await rejection

    await vi.advanceTimersByTimeAsync(1000)

    expect(mocks.read).toHaveBeenCalledTimes(1)
  })

  it('limits simultaneous requests to two', async () => {
    const { readTeamAvatar } = await import('./team-avatar-loader')

    const completions: Array<() => void> = []

    mocks.read.mockImplementation(() =>
      new Promise<null>(resolve => {
        completions.push(() => resolve(null))
      }),
    )

    const requests = ['a', 'b', 'c'].map(user =>
      readTeamAvatar(user, new AbortController().signal),
    )

    await vi.advanceTimersByTimeAsync(2000)

    expect(mocks.read).toHaveBeenCalledTimes(2)

    completions[0]()

    await vi.advanceTimersByTimeAsync(0)

    expect(mocks.read).toHaveBeenCalledTimes(3)

    completions[1]()
    completions[2]()

    await Promise.all(requests)
  })

  it('aborts an active request after its deadline', async () => {
    const { readTeamAvatar } = await import('./team-avatar-loader')

    mocks.read.mockImplementation(
      (_userId: string, signal: AbortSignal) =>
        new Promise<null>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
        }),
    )

    const request = readTeamAvatar(
      'user-a',
      new AbortController().signal,
    )

    const rejection = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    })

    await vi.advanceTimersByTimeAsync(10_000)

    await rejection
  })
})
