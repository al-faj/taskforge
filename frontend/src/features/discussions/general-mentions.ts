export type MentionCandidate = { id: string; name: string }
export type MentionFragment = { start: number; full: string; search: string }
/** Only the active @token immediately preceding the caret opens suggestions. */
export function detectMentionFragment(text: string, cursor: number): MentionFragment | null {
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length) return null
  const before = text.slice(0, cursor)
  const match = /(^|[\s(])@([\p{L}\p{N} _.'-]{0,70})$/u.exec(before)
  if (!match || match[2]!.endsWith(' ')) return null
  return { start: cursor - match[2]!.length - 1, full: `@${match[2]}`, search: match[2]!.trim().toLocaleLowerCase() }
}
export function filterMentionCandidates(people: MentionCandidate[], search: string, selectedIds: string[]) {
  const selected = new Set(selectedIds)
  return people.filter(person => person.name.toLocaleLowerCase().includes(search) && (!selected.has(person.id) || selectedIds.length < 10))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
export function getRetainedMentionIds(text: string, people: MentionCandidate[]): string[] {
  return [...new Set(people.filter(person => text.includes(`@${person.name}`)).map(person => person.id))].slice(0, 10)
}
export function mentionDisplayParts(text: string, ids: string[], people: MentionCandidate[]) {
  const names = people.filter(person => ids.includes(person.id)).map(p => p.name).sort((a,b) => b.length - a.length)
  if (names.length === 0) return [{ text, mentioned: false }]
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[\\s(])(@(?:${names.map(escape).join('|')}))(?=$|[\\s.,!?;:)])`, 'gu')
  const result: { text: string; mentioned: boolean }[] = []
  let start = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const at = match.index + match[1]!.length
    if (at > start) result.push({ text: text.slice(start, at), mentioned: false })
    result.push({ text: match[2]!, mentioned: true })
    start = at + match[2]!.length
  }
  if (start < text.length) result.push({ text: text.slice(start), mentioned: false })
  return result.length ? result : [{ text, mentioned: false }]
}
