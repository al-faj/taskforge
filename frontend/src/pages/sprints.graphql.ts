import { gql } from '@apollo/client'

export const SPRINT_WORKSPACE = gql`
  query SprintWorkspace($input: SprintWorkspaceInput!) {
    sprintWorkspace(input: $input) {
      projectId
      canManage
      activeSprintId
      hasMore
      sprints {
        id
        name
        goal
        status
        startDate
        endDate
        startedAt
        completedAt
        baselineTaskCount
        updatedAt
      }
      selectedSprint {
        id
        name
        goal
        status
        startDate
        endDate
        startedAt
        completedAt
        baselineTaskCount
        updatedAt
      }
      board { taskId title status }
      backlog { taskId title status }
      completedTasks
      totalTasks
      progress
      burndownHistoryAvailable
      burndown { at ideal actual }
      velocity {
        sprintId
        name
        completedAt
        plannedTasks
        completedTasks
      }
    }
  }
`

export const CREATE_SPRINT = gql`
  mutation CreateSprint($input: SprintDetailsInput!) {
    createSprint(input: $input) { id status }
  }
`

export const UPDATE_SPRINT = gql`
  mutation UpdateSprint($input: SprintUpdateInput!) {
    updateSprint(input: $input) { id updatedAt }
  }
`

export const ADD_SPRINT_TASK = gql`
  mutation AddSprintTask($input: SprintTaskInput!) {
    addTaskToSprint(input: $input)
  }
`

export const REMOVE_SPRINT_TASK = gql`
  mutation RemoveSprintTask($input: SprintTaskInput!) {
    removeTaskFromSprint(input: $input)
  }
`

export const START_SPRINT = gql`
  mutation StartSprint($input: SprintRefInput!) {
    startSprint(input: $input) { id status }
  }
`

export const COMPLETE_SPRINT = gql`
  mutation CompleteSprint($input: SprintRefInput!) {
    completeSprint(input: $input) { id status }
  }
`
