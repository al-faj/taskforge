/** The discussion composer follows Slack-like Enter / Shift+Enter behavior. */
export type CommentSendKey = {
  key: string
  shiftKey: boolean
  altKey: boolean
  repeat: boolean
  isComposing: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

export function isCommentSendKey(event: CommentSendKey): boolean {
  return event.key === 'Enter' &&
    !event.shiftKey && !event.altKey && !event.repeat && !event.isComposing
}
