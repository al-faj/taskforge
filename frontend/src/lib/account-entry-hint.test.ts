import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_ENTRY_HINT_KEY, hasAccountEntryHint, rememberAccountEntry } from './account-entry-hint'

afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

describe('browser account-entry preference', () => {
  it('defaults to signup without a recorded success', () => {
    localStorage.removeItem(ACCOUNT_ENTRY_HINT_KEY)
    expect(hasAccountEntryHint()).toBe(false)
  })
  it('stores only a non-identifying boolean hint', () => {
    rememberAccountEntry()
    expect(localStorage.getItem(ACCOUNT_ENTRY_HINT_KEY)).toBe('1')
    expect(hasAccountEntryHint()).toBe(true)
  })
  it('does not interrupt authentication when browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => rememberAccountEntry()).not.toThrow()
    expect(hasAccountEntryHint()).toBe(true)
  })
})
