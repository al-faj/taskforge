import { describe, expect, it } from 'vitest'
import { shouldGroupAdjacentMessages } from './message-grouping'

const message = { authorId: 'user-1', createdAt: '2026-12-14T10:00:00.000Z', parentId: null,
  deletedAt: null, pinnedAt: null }

describe('adjacent conversation message grouping', () => {
  it('groups nearby messages by the same author', () => {
    expect(shouldGroupAdjacentMessages(message, {
      ...message, createdAt: '2026-12-14T10:04:59.000Z',
    })).toBe(true)
  })
  it('does not group unrelated people or older messages', () => {
    expect(shouldGroupAdjacentMessages(message, { ...message, authorId: 'user-2' })).toBe(false)
    expect(shouldGroupAdjacentMessages(message, {
      ...message, createdAt: '2026-12-14T10:05:01.000Z',
    })).toBe(false)
  })
  it('keeps deleted and pinned messages visually separate', () => {
    expect(shouldGroupAdjacentMessages(message, { ...message, deletedAt: '2026-12-14' })).toBe(false)
    expect(shouldGroupAdjacentMessages({ ...message, pinnedAt: '2026-12-14' }, message)).toBe(false)
  })
  it('does not merge different reply roots or invalid dates', () => {
    expect(shouldGroupAdjacentMessages(message, { ...message, parentId: 'parent-1' })).toBe(false)
    expect(shouldGroupAdjacentMessages(message, { ...message, createdAt: 'not-a-date' })).toBe(false)
    expect(shouldGroupAdjacentMessages(undefined, message)).toBe(false)
  })
})
