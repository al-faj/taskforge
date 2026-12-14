import { describe, expect, it } from 'vitest'
import { detectMentionFragment, filterMentionCandidates, getRetainedMentionIds, mentionDisplayParts } from './general-mentions'
const people = [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob Smith' }, { id: 'c', name: 'Álvaro' }]
describe('General project mentions', () => {
  it('finds active @ token at caret, including names with spaces and accents', () => {
    expect(detectMentionFragment('hi @Ál', 6)?.search).toBe('ál')
    expect(detectMentionFragment('hi @Bob Sm', 10)?.search).toBe('bob sm')
  })
  it('closes the picker after a completed mention followed by a space', () => {
    expect(detectMentionFragment('@Bob Smith ', 11)).toBeNull()
  })
  it('avoids unrelated text and invalid cursors', () => {
    expect(detectMentionFragment('email@domain', 12)).toBeNull()
    expect(detectMentionFragment('abc', 99)).toBeNull()
  })
  it('sorts and filters candidates without using organization-wide data', () => {
    expect(filterMentionCandidates(people, 'bob', []).map(x => x.id)).toEqual(['bob'])
  })
  it('drops removed mention IDs and deduplicates them', () => {
    expect(getRetainedMentionIds('Hi @Alice', [people[0]!, people[0]!, people[1]!])).toEqual(['alice'])
  })
  it('highlights confirmed mentions only, preserving all other content', () => {
    const parts = mentionDisplayParts('hi @Alice and @Bob Smith!', ['alice', 'bob'], people)
    expect(parts.filter(p => p.mentioned).map(p => p.text)).toEqual(['@Alice','@Bob Smith'])
    expect(parts.map(p => p.text).join('')).toBe('hi @Alice and @Bob Smith!')
  })
  it('never highlights arbitrary mentions or name prefixes', () => {
    expect(mentionDisplayParts('hello @AliceX', ['alice'], people).some(p => p.mentioned)).toBe(false)
  })
})
