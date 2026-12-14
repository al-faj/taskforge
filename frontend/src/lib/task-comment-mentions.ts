export type TaskCommentMentionFragment = {
  search: string
  start: number
  leadingSpace: boolean
}

export function taskCommentMentionFragment(
  content: string,
  cursor: number,
): TaskCommentMentionFragment | null {
  const boundedCursor = Math.max(0, Math.min(cursor, content.length))
  const match = /(?:^|\s)@([A-Za-z0-9_-]*)$/.exec(
    content.slice(0, boundedCursor),
  )
  if (!match) return null
  return {
    search: match[1],
    start: boundedCursor - match[0].length,
    leadingSpace: match[0].startsWith(' '),
  }
}
