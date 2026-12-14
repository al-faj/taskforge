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
  version: vi.fn(() => 1),
  create: vi.fn(() => 'blob:synthetic-photo'),
  revoke: vi.fn(),
}))

vi.mock('./avatar-api', () => ({
  readAvatar: mocks.read,
}))

vi.mock('./auth-tokens', () => ({
  getSessionVersion: mocks.version,
}))

import {
  clearAvatarStore,
  getAvatarSnapshot,
  invalidateAvatar,
  subscribeAvatar,
} from './avatar-store'
import { notifySessionChanged } from './session-change'

const USER = '11111111-1111-4111-8111-111111111111'

const photo = new Blob(['synthetic'], {
  type: 'image/webp',
})

describe('shared private avatar store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.version.mockReturnValue(1)
    mocks.read.mockResolvedValue(photo)

    vi.stubGlobal('URL', {
      createObjectURL: mocks.create,
      revokeObjectURL: mocks.revoke,
    })
  })

  afterEach(() => {
    clearAvatarStore()
    vi.unstubAllGlobals()
  })

  it('deduplicates requests for the same user and session', async () => {
    const first = vi.fn()
    const second = vi.fn()

    const a = subscribeAvatar(USER, 1, first)
    const b = subscribeAvatar(USER, 1, second)

    await vi.waitFor(() => {
      expect(getAvatarSnapshot(USER, 1))
        .toBe('blob:synthetic-photo')
    })

    expect(mocks.read).toHaveBeenCalledTimes(1)
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalled()
    expect(second).toHaveBeenCalled()

    a()
    b()
  })

  it('retains a photo while another component is using it', async () => {
    const a = subscribeAvatar(USER, 1, vi.fn())
    const b = subscribeAvatar(USER, 1, vi.fn())

    await vi.waitFor(() => {
      expect(getAvatarSnapshot(USER, 1)).not.toBeNull()
    })

    a()
    await Promise.resolve()

    expect(mocks.revoke).not.toHaveBeenCalled()

    b()
    await Promise.resolve()

    expect(getAvatarSnapshot(USER, 1)).toBeNull()
    expect(mocks.revoke).toHaveBeenCalledTimes(1)
  })

  it('refreshes the shared photo after replacement', async () => {
    const unsubscribe = subscribeAvatar(USER, 1, vi.fn())

    await vi.waitFor(() => {
      expect(getAvatarSnapshot(USER, 1)).not.toBeNull()
    })

    invalidateAvatar(USER, 1)

    await vi.waitFor(() => {
      expect(mocks.create).toHaveBeenCalledTimes(2)
    })

    expect(mocks.read).toHaveBeenCalledTimes(2)
    expect(mocks.revoke).toHaveBeenCalledTimes(1)

    unsubscribe()
  })

  it('restores initials after photo removal', async () => {
    const unsubscribe = subscribeAvatar(USER, 1, vi.fn())

    await vi.waitFor(() => {
      expect(getAvatarSnapshot(USER, 1)).not.toBeNull()
    })

    mocks.read.mockResolvedValue(null)

    invalidateAvatar(USER, 1)

    expect(getAvatarSnapshot(USER, 1)).toBeNull()
    expect(mocks.revoke).toHaveBeenCalledTimes(1)

    unsubscribe()
  })

  it('clears private object URLs when the session changes', async () => {
    const unsubscribe = subscribeAvatar(USER, 1, vi.fn())

    await vi.waitFor(() => {
      expect(getAvatarSnapshot(USER, 1)).not.toBeNull()
    })

    mocks.version.mockReturnValue(2)
    notifySessionChanged()

    expect(getAvatarSnapshot(USER, 1)).toBeNull()
    expect(getAvatarSnapshot(USER, 2)).toBeNull()
    expect(mocks.revoke).toHaveBeenCalledTimes(1)

    unsubscribe()
  })

  it('rejects subscriptions from an outdated session', () => {
    mocks.version.mockReturnValue(2)

    const unsubscribe = subscribeAvatar(USER, 1, vi.fn())

    expect(mocks.read).not.toHaveBeenCalled()

    unsubscribe()
  })

  it('ignores an image that arrives after logout', async () => {
    let finish!: (value: Blob) => void

    mocks.read.mockImplementation(() =>
      new Promise<Blob>(resolve => {
        finish = resolve
      }),
    )

    const unsubscribe = subscribeAvatar(USER, 1, vi.fn())

    const signal = mocks.read.mock.calls[0][1] as AbortSignal

    mocks.version.mockReturnValue(2)
    notifySessionChanged()

    expect(signal.aborted).toBe(true)

    finish(photo)
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.create).not.toHaveBeenCalled()
    expect(getAvatarSnapshot(USER, 2)).toBeNull()

    unsubscribe()
  })

  it('ignores an invalidation from an outdated session', () => {
    mocks.version.mockReturnValue(2)

    invalidateAvatar(USER, 1)

    expect(mocks.read).not.toHaveBeenCalled()
  })
})
