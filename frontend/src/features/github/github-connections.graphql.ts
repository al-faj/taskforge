import { gql } from '@apollo/client'

export interface GitHubRepository {
  id: string
  ownerLogin: string
  name: string
  isPrivate: boolean
  isArchived: boolean
  status: 'ACTIVE' | 'REMOVED' | 'DISCONNECTED'
  projectIds: string[]
}

export interface GitHubConnection {
  id: string
  organizationId: string
  accountLogin: string
  status: 'ACTIVE' | 'DISCONNECTED'
  lastVerifiedAt: string
  repositories: GitHubRepository[]
}

export const GITHUB_CONNECTIONS = gql`
  query GitHubConnections($organizationId: ID!) {
    githubConnections(organizationId: $organizationId) {
      id
      organizationId
      accountLogin
      status
      lastVerifiedAt
      repositories {
        id
        ownerLogin
        name
        isPrivate
        isArchived
        status
        projectIds
      }
    }
  }
`

export const BEGIN_GITHUB_CONNECTION = gql`
  mutation BeginGitHubConnection($organizationId: ID!) {
    beginGitHubConnection(organizationId: $organizationId) {
      installationUrl
      expiresAt
    }
  }
`

export const PREPARE_GITHUB_AUTHORIZATION = gql`
  mutation PrepareGitHubAuthorization(
    $input: PrepareGitHubAuthorizationInput!
  ) {
    prepareGitHubAuthorization(input: $input) {
      authorizationUrl
      expiresAt
    }
  }
`

export const COMPLETE_GITHUB_CONNECTION = gql`
  mutation CompleteGitHubConnection(
    $input: CompleteGitHubConnectionInput!
  ) {
    completeGitHubConnection(input: $input) {
      id
      organizationId
      status
    }
  }
`

export const LINK_GITHUB_REPOSITORY = gql`
  mutation LinkGitHubRepository(
    $input: GitHubProjectRepositoryInput!
  ) {
    linkGitHubRepository(input: $input) {
      id
      projectIds
    }
  }
`

export const UNLINK_GITHUB_REPOSITORY = gql`
  mutation UnlinkGitHubRepository(
    $input: GitHubProjectRepositoryInput!
  ) {
    unlinkGitHubRepository(input: $input)
  }
`

export const DISCONNECT_GITHUB_CONNECTION = gql`
  mutation DisconnectGitHubConnection(
    $organizationId: ID!
    $connectionId: ID!
  ) {
    disconnectGitHubConnection(
      organizationId: $organizationId
      connectionId: $connectionId
    )
  }
`

export const BEGIN_GITHUB_RECONNECT = gql`
  mutation BeginGitHubReconnect(
    $organizationId: ID!
    $connectionId: ID!
  ) {
    beginGitHubReconnect(
      organizationId: $organizationId
      connectionId: $connectionId
    ) {
      authorizationUrl
      expiresAt
      installationId
    }
  }
`
