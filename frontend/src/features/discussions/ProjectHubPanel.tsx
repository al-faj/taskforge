import { gql } from '@apollo/client'
import { useQuery } from '@apollo/client/react'
import { Link } from 'react-router-dom'
import './ProjectHubPanel.css'
import './ProjectHubLogo.css'

type TaskPreview = {
  id: string
  title: string
  status: string
  priority?: string
  description?: string | null
  dueDate?: string | Date | null
}

type PinnedMessage = {
  id: string
  content: string
  createdAt: string
  deletedAt: string | null
  author: { id: string; name: string }
}

const PINNED_GENERAL = gql`
  query ProjectHubPinnedGeneral($organizationId: ID!, $projectId: ID!) {
    projectGeneralPinnedMessages(organizationId: $organizationId, projectId: $projectId) {
      id content createdAt deletedAt author { id name }
    }
  }
`

function readable(value: string | undefined) {
  return value ? value.toLowerCase().replaceAll('_', ' ') : 'Unknown'
}

function shortDate(value: string | Date | null | undefined) {
  if (!value) return 'Not set'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not set' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/** Data is scoped by existing authenticated project queries. No synthetic insights. */
export default function ProjectHubPanel({ organizationId, projectId, projectName,
  isGeneral, selectedTask, tasks, totalCount, onChooseTask, onChooseGeneral,
  onOpenAi }: {
  organizationId: string
  projectId: string
  projectName: string
  isGeneral: boolean
  selectedTask?: TaskPreview
  tasks: TaskPreview[]
  totalCount?: number
  onChooseTask: (taskId: string) => void
  onChooseGeneral: () => void
  onOpenAi: () => void
}) {
  const { data, loading, error } = useQuery<{ projectGeneralPinnedMessages: PinnedMessage[] }>(PINNED_GENERAL, {
    variables: { organizationId, projectId },
    skip: !organizationId || !projectId,
    fetchPolicy: 'cache-and-network',
    pollInterval: 15_000,
  })
  const pins = data?.projectGeneralPinnedMessages?.filter(message => !message.deletedAt) ?? []
  return (
    <aside className="tf-project-hub" aria-label="Project context and pinned updates">
      <header className="tf-project-hub-header">
        <div className="tf-project-hub-brand tf-project-hub-brand--image" aria-hidden="true">
          <img src="/taskforge-project-hub-logo.webp" alt="" loading="eager" decoding="async" />
        </div>
        <div>
          <span className="tf-project-hub-eyebrow">PROJECT CONTEXT</span>
          <h2>Project Hub</h2>
        </div>
      </header>
      <div className="tf-project-hub-scroll">
        <section className="tf-project-hub-intro" aria-label="Selected project">
          <span className="tf-project-hub-eyebrow">CURRENT PROJECT</span>
          <strong>{projectName}</strong>
          <p>{isGeneral ? 'Discuss updates in # General and keep the team aligned.' : 'Context for the selected task conversation.'}</p>
          {isGeneral && <button className="tf-project-hub-primary" type="button" onClick={onOpenAi}>✦ Ask Forge AI about this project</button>}
        </section>

        {selectedTask && <section className="tf-project-hub-section" aria-label="Current task overview">
          <div className="tf-project-hub-section-title"><h3>Current task</h3><span className="tf-project-hub-chip">TASK</span></div>
          <strong className="tf-project-hub-task-title">{selectedTask.title}</strong>
          <dl className="tf-project-hub-facts">
            <div><dt>Status</dt><dd>{readable(selectedTask.status)}</dd></div>
            <div><dt>Priority</dt><dd>{readable(selectedTask.priority)}</dd></div>
            <div><dt>Due date</dt><dd>{shortDate(selectedTask.dueDate)}</dd></div>
          </dl>
          {selectedTask.description?.trim() && <p className="tf-project-hub-description">{selectedTask.description}</p>}
          <button className="tf-project-hub-primary" type="button" onClick={onOpenAi}>✦ Ask Forge AI about this task</button>
          <small className="tf-project-hub-note">Choose task-thread or entire-project analysis inside Forge AI.</small>
        </section>}

        <section className="tf-project-hub-section" aria-label="Pinned project updates">
          <div className="tf-project-hub-section-title"><h3>Pinned updates</h3>{!loading && !error && <span className="tf-project-hub-count">{pins.length}</span>}</div>
          {loading && !data && <p className="tf-project-hub-muted" role="status">Loading pinned messages…</p>}
          {error && <p className="tf-project-hub-muted" role="alert">Pinned updates unavailable for this project.</p>}
          {!loading && !error && pins.length === 0 && <p className="tf-project-hub-muted">No pinned messages yet. Important decisions pinned in # General appear here.</p>}
          {pins.slice(0, 5).map(pin => <div className="tf-project-hub-pin" key={pin.id}>
            <div className="tf-project-hub-pin-author"><span aria-hidden="true">📌</span><strong>{pin.author.name}</strong><time dateTime={pin.createdAt}>{shortDate(pin.createdAt)}</time></div>
            <p>{pin.content}</p>
          </div>)}
          <button type="button" className="tf-project-hub-text-action" onClick={onChooseGeneral}>Open # General →</button>
        </section>

        <section className="tf-project-hub-section" aria-label="Project task shortcuts">
          <div className="tf-project-hub-section-title"><h3>Task threads</h3>{totalCount !== undefined && <span className="tf-project-hub-count">{totalCount}</span>}</div>
          {tasks.length === 0 && <p className="tf-project-hub-muted">No task threads available on this page.</p>}
          {tasks.slice(0, 6).map(task => <button type="button" className={`tf-project-hub-shortcut${selectedTask?.id === task.id ? ' is-active' : ''}`} key={task.id} onClick={() => onChooseTask(task.id)}>
            <span className="tf-project-hub-shortcut-icon" aria-hidden="true">#</span>
            <span><strong>{task.title}</strong><small>{readable(task.status)}</small></span>
            <span className="tf-project-hub-arrow" aria-hidden="true">↗</span>
          </button>)}
          {totalCount !== undefined && <p className="tf-project-hub-note">Showing {tasks.length} of {totalCount} tasks in the currently loaded task page.</p>}
          <Link to="/tasks" className="tf-project-hub-text-action">Open task manager →</Link>
        </section>
      </div>
    </aside>
  )
}
