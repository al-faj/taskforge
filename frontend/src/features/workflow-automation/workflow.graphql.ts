import { gql } from '@apollo/client'

export interface WorkflowRule {
  id: string
  trigger: string
  action: string
  enabled: boolean
  effectiveAt: string
}

export interface WorkflowExecution {
  id: string
  taskId: string
  ruleId: string
  trigger: string
  outcome: string
  reason: string | null
  createdAt: string
}

export interface WorkflowHistoryPage {
  items: WorkflowExecution[]
  hasMore: boolean
  nextCursor: string | null
}

export const WORKFLOW_RULES = gql`
  query WorkflowRules(
    $organizationId: ID!
    $projectId: ID!
  ) {
    workflowRules(
      organizationId: $organizationId
      projectId: $projectId
    ) {
      id trigger action enabled effectiveAt
    }
  }
`

export const CREATE_WORKFLOW_RULE = gql`
  mutation CreateWorkflowRule(
    $organizationId: ID!
    $projectId: ID!
    $trigger: String!
    $action: String!
  ) {
    createWorkflowRule(
      organizationId: $organizationId
      projectId: $projectId
      trigger: $trigger
      action: $action
    ) {
      id trigger action enabled effectiveAt
    }
  }
`

export const TOGGLE_WORKFLOW_RULE = gql`
  mutation ToggleWorkflowRule(
    $organizationId: ID!
    $projectId: ID!
    $ruleId: ID!
    $enabled: Boolean!
  ) {
    setWorkflowRuleEnabled(
      organizationId: $organizationId
      projectId: $projectId
      ruleId: $ruleId
      enabled: $enabled
    ) {
      id trigger action enabled effectiveAt
    }
  }
`

export const WORKFLOW_HISTORY = gql`
  query WorkflowHistory(
    $organizationId: ID!
    $projectId: ID!
    $after: String
  ) {
    workflowExecutions(
      organizationId: $organizationId
      projectId: $projectId
      after: $after
    ) {
      items {
        id taskId ruleId trigger outcome reason createdAt
      }
      hasMore
      nextCursor
    }
  }
`
