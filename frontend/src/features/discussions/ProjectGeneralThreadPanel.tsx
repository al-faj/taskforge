import { AttachmentList } from './DiscussionAttachments'
import { useDiscussionFileList } from './use-discussion-attachments'
import type { Scope } from './discussion-attachment-api'
import { Avatar } from '../../components/Avatar'
import { GeneralReplyThread, type GeneralMessage } from './ProjectGeneral'

type Props = {
  organizationId: string
  projectId: string
  parent: GeneralMessage
  userId: string
  canModerate: boolean
  onChanged: () => void
  onClose: () => void
}

/** Reuses the existing, authenticated General reply queries and mutations. */
export default function ProjectGeneralThreadPanel({ organizationId, projectId, parent,
  userId, canModerate, onChanged, onClose }: Props) {
  const scope: Scope = { organizationId, projectId, kind: 'GENERAL' }
  const files = useDiscussionFileList(scope, parent.deletedAt ? [] : [parent.id])
  return <aside className="tf-general tf-context-thread-pane" aria-label="Selected message thread">
    <header className="tf-context-thread-heading">
      <div>
        <span className="tf-context-eyebrow">CONVERSATION</span>
        <h2>Message thread</h2>
      </div>
      <button type="button" onClick={onClose} aria-label="Close message thread" title="Close thread">×</button>
    </header>
    <div className="tf-context-thread-scroll">
      <article className="tf-context-parent-message">
        <Avatar userId={parent.author.id} name={parent.author.name} className="tf-general-thread-avatar" />
        <div>
          <div className="tf-general-message-meta">
            <strong>{parent.author.name}</strong>
            <time dateTime={parent.createdAt}>{new Date(parent.createdAt).toLocaleString()}</time>
          </div>
          <p className={parent.deletedAt ? 'tf-general-removed' : 'tf-general-text'}>{parent.content}</p>
          {!parent.deletedAt && <AttachmentList scope={scope} items={files.rows} />}
        </div>
      </article>
      <GeneralReplyThread key={parent.id} organizationId={organizationId} projectId={projectId}
        parent={parent} userId={userId} canModerate={canModerate} onChanged={onChanged} />
    </div>
  </aside>
}
