import { gql } from '@apollo/client'

export const DRAFT_FIELDS = gql`
  fragment AiPlannerDraftFields on AiPlanningDraftView {
    id
    organizationId
    projectId
    createdById
    status
    requirements
    currentVersion
    document
    createdAt
    updatedAt
    approvedAt
  }
`

export const JOB_FIELDS = gql`
  fragment AiPlannerJobFields on AiPlanningJobView {
    id
    organizationId
    projectId
    draftId
    requestedById
    action
    status
    reservationStatus
    baseVersion
    resultVersion
    errorCode
    cancelRequestedAt
    startedAt
    completedAt
    createdAt
    updatedAt
  }
`

export const LIST_DRAFTS = gql`
  query AiPlannerDrafts($input: ListAiPlanningDraftsInput!) {
    aiPlanningDrafts(input: $input) {
      ...AiPlannerDraftFields
    }
  }
  ${DRAFT_FIELDS}
`

export const GET_DRAFT = gql`
  query AiPlannerDraft($organizationId: ID!, $draftId: ID!) {
    aiPlanningDraft(
      organizationId: $organizationId
      draftId: $draftId
    ) {
      ...AiPlannerDraftFields
    }
  }
  ${DRAFT_FIELDS}
`

export const CREATE_DRAFT = gql`
  mutation AiPlannerCreateDraft($input: CreateAiPlanningDraftInput!) {
    createAiPlanningDraft(input: $input) {
      ...AiPlannerDraftFields
    }
  }
  ${DRAFT_FIELDS}
`

export const UPDATE_DRAFT = gql`
  mutation AiPlannerUpdateDraft($input: UpdateAiPlanningDraftInput!) {
    updateAiPlanningDraft(input: $input) {
      ...AiPlannerDraftFields
    }
  }
  ${DRAFT_FIELDS}
`

export const REQUEST_JOB = gql`
  mutation AiPlannerRequestJob($input: RequestAiPlanningJobInput!) {
    requestAiPlanningJob(input: $input) {
      ...AiPlannerJobFields
    }
  }
  ${JOB_FIELDS}
`

export const GET_JOB = gql`
  query AiPlannerJob($organizationId: ID!, $jobId: ID!) {
    aiPlanningJob(
      organizationId: $organizationId
      jobId: $jobId
    ) {
      ...AiPlannerJobFields
    }
  }
  ${JOB_FIELDS}
`

export const LIST_JOBS = gql`
  query AiPlannerJobs($input: ListAiPlanningJobsInput!) {
    aiPlanningJobs(input: $input) {
      ...AiPlannerJobFields
    }
  }
  ${JOB_FIELDS}
`

export const CANCEL_JOB = gql`
  mutation AiPlannerCancelJob($organizationId: ID!, $jobId: ID!) {
    cancelAiPlanningJob(
      organizationId: $organizationId
      jobId: $jobId
    ) {
      ...AiPlannerJobFields
    }
  }
  ${JOB_FIELDS}
`

export const APPROVE_DRAFT = gql`
  mutation AiPlannerApproveDraft($input: ApproveAiPlanningDraftInput!) {
    approveAiPlanningDraft(input: $input) {
      draftId
      taskIds
      alreadyApproved
    }
  }
`

export const GET_USAGE = gql`
  query AiPlannerUsage($input: AiPlanningUsageInput!) {
    aiPlanningUsage(input: $input) {
      scope
      limit
      usedRequests
      reservedRequests
      inFlight
      inputTokens
      outputTokens
      bucketStart
    }
  }
`
