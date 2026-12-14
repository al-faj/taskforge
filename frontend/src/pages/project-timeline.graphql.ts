import { gql } from '@apollo/client'

export const PROJECT_TIMELINE = gql`
  query ProjectTimeline($organizationId: ID!, $projectId: ID!) {
    projectTimeline(organizationId: $organizationId, projectId: $projectId) {
      projectId
      archived
      canEditSchedule
      progress
      tasks {
        id parentId title status priority assigneeId
        startDate dueDate progress
      }
      dependencies {
        taskId blockingTaskId
      }
    }
  }
`

export const UPDATE_TIMELINE_TASK = gql`
  mutation UpdateTimelineTask($input: UpdateTaskInput!) {
    updateTask(input: $input) { id }
  }
`

export const UPDATE_TIMELINE_SUBTASK = gql`
  mutation UpdateTimelineSubtask($input: UpdateTaskInput!) {
    updateSubtask(input: $input) { id }
  }
`
