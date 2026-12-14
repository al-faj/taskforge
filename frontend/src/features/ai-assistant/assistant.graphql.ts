import { gql } from '@apollo/client'

export interface AssistantStatus {
  enabled: boolean
  canManageConsent: boolean
  canIndex: boolean
}

export interface AssistantTask {
  id: string
  title: string
}

export interface AssistantTaskPage {
  items: AssistantTask[]
  hasMore: boolean
  nextCursor: string | null
}

export interface AssistantJob {
  jobId: string
  taskId: string
  state: string
}

export interface AssistantAnswer {
  answer: string
  citedTaskIds: string[]
  insufficientContext: boolean
  retrievedChunks: number
  staleCandidates: number
  metrics: {
    total: number
    todo: number
    inProgress: number
    inReview: number
    completed: number
    overdue: number
    blocked: number
    completionPercentage: number
  }
}

export const ASSISTANT_STATUS = gql`
  query AssistantStatus(
    $organizationId: ID!
    $projectId: ID!
  ) {
    aiAssistantStatus(
      organizationId: $organizationId
      projectId: $projectId
    ) {
      enabled
      canManageConsent
      canIndex
    }
  }
`

export const ASSISTANT_TASKS = gql`
  query AssistantTasks(
    $organizationId: ID!
    $projectId: ID!
    $after: ID
  ) {
    aiAssistantTasks(
      organizationId: $organizationId
      projectId: $projectId
      after: $after
    ) {
      items { id title }
      hasMore
      nextCursor
    }
  }
`

export const ASSISTANT_CONSENT = gql`
  mutation AssistantConsent(
    $organizationId: ID!
    $projectId: ID!
    $enabled: Boolean!
    $privacyAcknowledged: Boolean!
  ) {
    setAiAssistantConsent(
      organizationId: $organizationId
      projectId: $projectId
      enabled: $enabled
      privacyAcknowledged: $privacyAcknowledged
    )
  }
`

export const ASSISTANT_INDEX = gql`
  mutation AssistantIndex(
    $organizationId: ID!
    $projectId: ID!
    $taskId: ID!
    $privacyAcknowledged: Boolean!
  ) {
    requestAiAssistantIndex(
      organizationId: $organizationId
      projectId: $projectId
      taskId: $taskId
      privacyAcknowledged: $privacyAcknowledged
    ) {
      jobId taskId state
    }
  }
`

export const ASSISTANT_INDEX_STATUS = gql`
  query AssistantIndexStatus(
    $organizationId: ID!
    $projectId: ID!
    $jobId: ID!
  ) {
    aiAssistantIndexStatus(
      organizationId: $organizationId
      projectId: $projectId
      jobId: $jobId
    ) {
      jobId taskId state
    }
  }
`

export const ASK_ASSISTANT = gql`
  mutation AskAssistant(
    $organizationId: ID!
    $projectId: ID!
    $question: String!
    $privacyAcknowledged: Boolean!
  ) {
    askAiAssistant(
      organizationId: $organizationId
      projectId: $projectId
      question: $question
      privacyAcknowledged: $privacyAcknowledged
    ) {
      answer
      citedTaskIds
      insufficientContext
      retrievedChunks
      staleCandidates
      metrics {
        total
        todo
        inProgress
        inReview
        completed
        overdue
        blocked
        completionPercentage
      }
    }
  }
`


export interface AssistantIndexBatch {
  jobs: AssistantJob[]
  paused: boolean
  hasMore: boolean
  nextCursor: string | null
}

export const ASSISTANT_PROJECT_INDEX = gql`
  mutation AssistantProjectIndex(
    $organizationId: ID!
    $projectId: ID!
    $privacyAcknowledged: Boolean!
    $after: ID
  ) {
    requestAiAssistantProjectIndex(
      organizationId: $organizationId
      projectId: $projectId
      privacyAcknowledged: $privacyAcknowledged
      after: $after
    ) {
      jobs { jobId taskId state }
      paused
      hasMore
      nextCursor
    }
  }
`
