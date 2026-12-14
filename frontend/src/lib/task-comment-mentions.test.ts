import { describe, expect, it } from 'vitest'
import { taskCommentMentionFragment } from './task-comment-mentions'

describe('task comment mention cursor handling', () => {
  it('uses the actual selection position instead of assuming the end of the draft', () => {
    expect(taskCommentMentionFragment('Hello @ali and team', 10)).toEqual({
      search: 'ali',
      start: 5,
      leadingSpace: true,
    })
    expect(taskCommentMentionFragment('Hello @ali and team', 19)).toBeNull()
  })

  it('bounds stale cursor positions after a draft is cleared', () => {
    expect(taskCommentMentionFragment('', 500)).toBeNull()
  })
})
