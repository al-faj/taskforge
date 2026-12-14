import { describe, expect, it } from 'vitest'
import { notificationDestination } from './inbox-destination'

describe('Inbox announcement links', () => {
  it('opens the scoped Discussions announcement without embedding announcement text', () => {
    const destination = notificationDestination({
      type: 'PROJECT_ANNOUNCEMENT',
      organizationId: 'org-id',
      projectId: 'project-id',
      announcementId: 'announcement-id',
    })
    expect(destination).toEqual({
      to: '/discussions?organizationId=org-id&projectId=project-id&channel=general&view=announcements&announcementId=announcement-id',
      label: 'View announcement',
    })
    expect(destination.to).not.toContain('title')
    expect(destination.to).not.toContain('body')
  })

  it('preserves General discussion and task notification destinations', () => {
    expect(notificationDestination({
      type: 'PROJECT_GENERAL_MENTION', organizationId: 'org', projectId: 'project', announcementId: null,
    })).toEqual({ to: '/discussions?organizationId=org&projectId=project&channel=general', label: 'Open discussion' })
    expect(notificationDestination({
      type: 'TASK_COMMENTED', organizationId: 'org', projectId: null, announcementId: null,
    })).toEqual({ to: '/tasks', label: 'View task' })
  })
})
