import { gql } from '@apollo/client'
import { useMutation, useQuery } from '@apollo/client/react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MY_ORGANIZATIONS } from '../../pages/tasks.graphql'
import './DiscussionInboxAlerts.css'

type Organization = { id: string; name: string }
type Alert = {
  id: string
  projectId: string | null
  generalMessageId: string | null
  parentMessageId: string | null
  organizationId: string
  message: string
  type: 'PROJECT_GENERAL_MENTION' | 'PROJECT_GENERAL_REPLY'
  readAt: string | null
  createdAt: string
}
const DISCUSSION_ALERTS = gql`
  query DiscussionInboxAlerts($input: NotificationsPaginationInput!) {
    discussionNotifications(input: $input) {
      items {
        id organizationId projectId generalMessageId parentMessageId
        message type readAt createdAt
      }
      hasMore nextCursor
    }
  }
`
const MARK_READ = gql`
  mutation DiscussionNotificationRead($input: MarkNotificationReadInput!) {
    markNotificationAsRead(input: $input) { id readAt }
  }
`

// Embedded at the top of the existing Inbox. The existing task notifications
// remain in Inbox's own view and are not duplicated here.
export default function DiscussionInboxAlerts() {
  const navigate = useNavigate()
  const [chosenOrg, setChosenOrg] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const { data: orgData } = useQuery<{ myOrganizations: Organization[] }>(MY_ORGANIZATIONS)
  const orgs = orgData?.myOrganizations ?? []
  const organizationId = orgs.some(org => org.id === chosenOrg) ? chosenOrg : orgs[0]?.id ?? ''
  const { data, loading, error, fetchMore, refetch } = useQuery<{
    discussionNotifications: { items: Alert[]; hasMore: boolean; nextCursor: string | null }
  }>(DISCUSSION_ALERTS, {
    variables: { input: { organizationId, first: 25 } },
    skip: !organizationId,
    fetchPolicy: 'network-only',
    pollInterval: 15000,
  })
  const [markRead] = useMutation(MARK_READ)
  const page = data?.discussionNotifications
  const alerts = page?.items ?? []

  async function open(alert: Alert) {
    if (!alert.projectId || !alert.generalMessageId || opening) return
    setOpening(alert.id)
    try {
      if (!alert.readAt) {
        await markRead({ variables: { input: { organizationId: alert.organizationId, notificationId: alert.id } } })
        await refetch()
      }
      const params = new URLSearchParams({
        organizationId: alert.organizationId,
        projectId: alert.projectId,
        channel: 'general',
        messageId: alert.generalMessageId,
      })
      if (alert.parentMessageId) params.set('parentMessageId', alert.parentMessageId)
      navigate(`/discussions?${params.toString()}`)
    } catch {
      setOpening(null)
    }
  }
  return (
    <section className="tf-discussion-alerts" aria-label="Discussion notifications">
      <div className="tf-discussion-alerts-heading">
        <div><span className="tf-discussion-alerts-kicker">COLLABORATION</span><h2>Discussion alerts</h2></div>
        {orgs.length > 1 && <label className="tf-discussion-alerts-org">
          Workspace
          <select aria-label="Discussion alerts workspace" value={organizationId} onChange={e => setChosenOrg(e.target.value)}>
            {orgs.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>
        </label>}
      </div>
      {loading && !page && <p role="status">Loading discussion alerts…</p>}
      {error && <p role="alert">Could not load discussion alerts.</p>}
      {!loading && !error && alerts.length === 0 && <p className="tf-discussion-alerts-empty">No mentions or replies in # General yet.</p>}
      {alerts.map(alert => <button
        type="button" key={alert.id} className={`tf-discussion-alert-item${alert.readAt ? '' : ' unread'}`}
        disabled={opening === alert.id || !alert.projectId || !alert.generalMessageId}
        onClick={() => void open(alert)}
      >
        <span className="tf-discussion-alert-icon" aria-hidden="true">{alert.type === 'PROJECT_GENERAL_MENTION' ? '@' : '↳'}</span>
        <span className="tf-discussion-alert-copy">
          <strong>{alert.message}</strong>
          <small>{new Date(alert.createdAt).toLocaleString()}</small>
        </span>
        {!alert.readAt && <span className="tf-discussion-alert-new">New</span>}
      </button>)}
      {page?.hasMore && page.nextCursor && <button type="button" className="tf-discussion-alert-more"
        onClick={() => void fetchMore({ variables: { input: { organizationId, first: 25, after: page.nextCursor } },
          updateQuery(previous, { fetchMoreResult }) {
            if (!fetchMoreResult) return previous
            const oldIds = new Set(previous.discussionNotifications.items.map(x => x.id))
            return { discussionNotifications: {
              ...fetchMoreResult.discussionNotifications,
              items: [...previous.discussionNotifications.items, ...fetchMoreResult.discussionNotifications.items.filter(x => !oldIds.has(x.id))],
            } }
          },
        })}>Load older alerts</button>}
    </section>
  )
}
