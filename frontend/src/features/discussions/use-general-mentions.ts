import { gql } from '@apollo/client'
import { useQuery } from '@apollo/client/react'
import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import {
  detectMentionFragment,
  filterMentionCandidates,
  getRetainedMentionIds,
  type MentionCandidate,
} from './general-mentions'

const GENERAL_MENTION_CANDIDATES = gql`
  query ProjectGeneralMentionCandidates($organizationId: ID!, $projectId: ID!) {
    projectGeneralMentionCandidates(organizationId: $organizationId, projectId: $projectId) { id name }
  }
`

type MentionState = {
  scope: string
  cursor: number
  members: MentionCandidate[]
  active: number
  dismissed: string | null
}

function initialState(scope: string): MentionState {
  return { scope, cursor: 0, members: [], active: 0, dismissed: null }
}

/** Only backend-authorized project members are suggested, never arbitrary organization users. */
export function useGeneralMentions({ organizationId, projectId, draft, setDraft }: {
  organizationId: string
  projectId: string
  draft: string
  setDraft: (value: string) => void
}) {
  const scope = `${organizationId}:${projectId}`
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [stored, setStored] = useState<MentionState>(() => initialState(scope))
  const state = stored.scope === scope ? stored : initialState(scope)
  const { data, loading } = useQuery<{ projectGeneralMentionCandidates: MentionCandidate[] }>(GENERAL_MENTION_CANDIDATES, {
    variables: { organizationId, projectId },
    skip: !organizationId || !projectId,
    fetchPolicy: 'cache-and-network',
  })
  const candidates = data?.projectGeneralMentionCandidates ?? []
  const fragment = detectMentionFragment(draft, state.cursor)
  const options = fragment && state.dismissed !== fragment.full
    ? filterMentionCandidates(candidates, fragment.search, state.members.map(member => member.id)).slice(0, 6)
    : []

  function updateState(update: (current: MentionState) => MentionState) {
    setStored(current => update(current.scope === scope ? current : initialState(scope)))
  }

  function change(value: string, position: number) {
    setDraft(value)
    updateState(current => ({
      ...current,
      cursor: position,
      dismissed: null,
      members: current.members.filter(user => value.includes(`@${user.name}`)),
    }))
  }

  function pick(person: MentionCandidate) {
    const input = inputRef.current
    const position = input?.selectionStart ?? state.cursor
    const match = detectMentionFragment(draft, position)
    if (!match || state.members.length >= 10 && !state.members.some(member => member.id === person.id)) return
    const insertion = `@${person.name} `
    const next = draft.slice(0, match.start) + insertion + draft.slice(position)
    if (next.length > 5000) return
    const nextCursor = match.start + insertion.length
    setDraft(next)
    updateState(current => ({
      ...current,
      cursor: nextCursor,
      members: [...current.members.filter(member => member.id !== person.id), person],
      active: 0,
      dismissed: null,
    }))
    window.requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(nextCursor, nextCursor)
    })
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (event.nativeEvent.isComposing || event.key === 'Process') return false
    if (event.key === 'Escape' && fragment) {
      event.preventDefault()
      updateState(current => ({ ...current, dismissed: fragment.full }))
      return true
    }
    if (!options.length) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      updateState(current => ({
        ...current,
        active: (current.active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length,
      }))
      return true
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      if (!event.repeat) pick(options[Math.min(state.active, options.length - 1)]!)
      return true
    }
    return false
  }

  return {
    inputRef,
    change,
    keyDown,
    pick,
    options,
    active: state.active,
    loading,
    mentionedUserIds: getRetainedMentionIds(draft, state.members),
    candidates,
    reset: () => setStored(initialState(scope)),
  }
}
