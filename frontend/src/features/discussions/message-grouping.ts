/** Visual grouping only: never changes message ordering or backend semantics. */
export type GroupableMessage = {
  authorId: string
  createdAt: string
  parentId?: string | null
  deletedAt?: string | null
  pinnedAt?: string | null
}

export function shouldGroupAdjacentMessages(
  previous: GroupableMessage | undefined,
  current: GroupableMessage,
): boolean {
  if (!previous || previous.authorId !== current.authorId) return false
  // Separate deleted, pinned, and different reply roots so their audit context
  // and moderation labels remain visible even when messages are close in time.
  if (previous.deletedAt || current.deletedAt || previous.pinnedAt || current.pinnedAt) return false
  if ((previous.parentId ?? null) !== (current.parentId ?? null)) return false
  const before = Date.parse(previous.createdAt)
  const after = Date.parse(current.createdAt)
  return Number.isFinite(before) && Number.isFinite(after)
    && after >= before && after - before <= 5 * 60 * 1000
}
