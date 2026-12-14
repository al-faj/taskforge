import { gql } from '@apollo/client'

export const ANNOUNCEMENTS = gql`
  query ProjectAnnouncements($input: ProjectAnnouncementsInput!) {
    projectAnnouncements(input: $input) {
      items {
        id organizationId projectId authorId title body priority pinned
        editedById pinnedById createdAt updatedAt author { id name }
      }
      hasMore
      nextCursor
    }
  }
`

export const CREATE_ANNOUNCEMENT = gql`
  mutation CreateProjectAnnouncement($input: CreateProjectAnnouncementInput!) {
    createProjectAnnouncement(input: $input) { id }
  }
`

export const ANNOUNCEMENT_BY_ID = gql`
  query ProjectAnnouncement($organizationId: ID!, $projectId: ID!, $announcementId: ID!) {
    projectAnnouncement(organizationId: $organizationId, projectId: $projectId, announcementId: $announcementId) {
      id organizationId projectId authorId title body priority pinned
      editedById pinnedById createdAt updatedAt author { id name }
    }
  }
`

export const UPDATE_ANNOUNCEMENT = gql`
  mutation UpdateProjectAnnouncement($input: UpdateProjectAnnouncementInput!) {
    updateProjectAnnouncement(input: $input) { id }
  }
`

export const SET_ANNOUNCEMENT_PIN = gql`
  mutation SetProjectAnnouncementPin($input: SetProjectAnnouncementPinInput!) {
    setProjectAnnouncementPin(input: $input) { id pinned }
  }
`

export const DELETE_ANNOUNCEMENT = gql`
  mutation DeleteProjectAnnouncement($input: DeleteProjectAnnouncementInput!) {
    deleteProjectAnnouncement(input: $input)
  }
`
