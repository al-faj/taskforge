import { afterEach, describe, expect, it, vi } from 'vitest'
import { canDismissMobile, isMobileViewport, isNativeBackdrop } from './mobile-dismiss'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe('mobile dismissal', () => {
  it('uses the mobile viewport breakpoint, not desktop', () => {
    const media = vi.fn().mockReturnValue({ matches: true })
    vi.stubGlobal('matchMedia', media)
    expect(isMobileViewport()).toBe(true)
    expect(media).toHaveBeenCalledWith('(max-width: 640px)')
    media.mockReturnValue({ matches: false })
    expect(isMobileViewport()).toBe(false)
  })
  it('allows a clean dialog but protects drafts', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(canDismissMobile()).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(canDismissMobile(true)).toBe(false)
    confirm.mockReturnValue(true)
    expect(canDismissMobile(true)).toBe(true)
  })
  it('recognizes only the native backdrop, not content or dialog padding', () => {
    const dialog = document.createElement('dialog')
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({ left: 10, right: 300, top: 20, bottom: 500, x: 10, y: 20, width: 290, height: 480, toJSON: () => ({}) })
    const event = { currentTarget: dialog, target: dialog, clientX: 5, clientY: 40 }
    expect(isNativeBackdrop(event)).toBe(true)
    expect(isNativeBackdrop({ ...event, clientX: 20 })).toBe(false)
    expect(isNativeBackdrop({ ...event, target: document.createElement('button') })).toBe(false)
  })
})
