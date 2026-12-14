import { mentionDisplayParts, type MentionCandidate } from './general-mentions'
import './GeneralMentions.css'

export function GeneralMentionPicker({ options, active, loading, onPick }: {
  options: MentionCandidate[]
  active: number
  loading: boolean
  onPick: (person: MentionCandidate) => void
}) {
  if (options.length === 0) return null
  return <div className="tf-general-mention-picker" role="listbox" aria-label="Mention project member">
    <div className="tf-general-mention-picker-title">Mention a project member</div>
    {options.map((person, index) => <button type="button" key={person.id}
      className={index === active ? 'is-active' : ''} role="option" aria-selected={index === active}
      onMouseDown={event => event.preventDefault()}
      onClick={() => onPick(person)}>
      <span className="tf-general-mention-avatar" aria-hidden="true">{person.name.slice(0, 1).toUpperCase()}</span>
      <span>{person.name}</span>
    </button>)}
    {loading && <span className="tf-general-mention-picker-hint">Updating members…</span>}
  </div>
}

/** JSX text nodes: never HTML injection, nor arbitrary external profile links. */
export function GeneralMentionText({ content, mentionedUserIds, candidates }: {
  content: string
  mentionedUserIds?: string[]
  candidates: MentionCandidate[]
}) {
  const parts = mentionDisplayParts(content, mentionedUserIds ?? [], candidates)
  return <>{parts.map((part, index) => part.mentioned
    ? <span key={index} className="tf-general-mention-chip">{part.text}</span>
    : <span key={index}>{part.text}</span>)}</>
}
