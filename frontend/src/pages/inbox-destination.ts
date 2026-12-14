type DiscussionNotification = {
  type: string
  organizationId: string
  projectId: string | null
  announcementId: string | null
}

export function notificationDestination(item: DiscussionNotification) {
  const isAnnouncement = item.type === 'PROJECT_ANNOUNCEMENT' && item.projectId && item.announcementId
  const isGeneral = (item.type === 'PROJECT_GENERAL_MENTION' || item.type === 'PROJECT_GENERAL_REPLY') && item.projectId
  return isAnnouncement
    ? {
        to: `/discussions?organizationId=${item.organizationId}&projectId=${item.projectId}&channel=general&view=announcements&announcementId=${item.announcementId}`,
        label: 'View announcement',
      }
    : isGeneral
      ? {
          to: `/discussions?organizationId=${item.organizationId}&projectId=${item.projectId}&channel=general`,
          label: 'Open discussion',
        }
      : { to: '/tasks', label: 'View task' }
}
