import { describe, expect, it } from 'vitest'
import { isCommentSendKey } from './comment-send-key'

const base = { key: 'Enter', shiftKey: false, altKey: false, repeat: false, isComposing: false }

describe('discussion comment keyboard shortcut', () => {
  it('submits on Enter', () => expect(isCommentSendKey(base)).toBe(true))
  it('preserves Ctrl+Enter', () => expect(isCommentSendKey({ ...base, ctrlKey: true })).toBe(true))
  it('preserves Meta+Enter', () => expect(isCommentSendKey({ ...base, metaKey: true })).toBe(true))
  it('allows Shift+Enter to insert a new line', () => expect(isCommentSendKey({ ...base, shiftKey: true })).toBe(false))
  it('does not submit during IME composition', () => expect(isCommentSendKey({ ...base, isComposing: true })).toBe(false))
  it('does not submit when Enter is held down', () => expect(isCommentSendKey({ ...base, repeat: true })).toBe(false))
  it('does not submit on Alt+Enter', () => expect(isCommentSendKey({ ...base, altKey: true })).toBe(false))
  it('does not submit on other keys', () => expect(isCommentSendKey({ ...base, key: 'b' })).toBe(false))
})
