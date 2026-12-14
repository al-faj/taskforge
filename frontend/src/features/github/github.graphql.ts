import { gql } from '@apollo/client';

export const GITHUB_PROJECT_ANALYTICS = gql`
  query GitHubProjectAnalytics(
    $organizationId: ID!
    $projectId: ID!
    $after: ID
  ) {
    githubProjectAnalytics(
      organizationId: $organizationId
      projectId: $projectId
      after: $after
    ) {
      availability
      linkedRepositories
      verifiedRepositories
      items {
        taskId
        commits
        openPullRequests
        draftPullRequests
        closedPullRequests
        mergedPullRequests
      }
      hasMore
      nextCursor
    }
  }
`;

export type GitHubAvailability =
  | 'DISABLED'
  | 'NOT_LINKED'
  | 'UNAVAILABLE'
  | 'PARTIAL'
  | 'AVAILABLE';

export interface GitHubTaskContribution {
  taskId: string;
  commits: number;
  openPullRequests: number;
  draftPullRequests: number;
  closedPullRequests: number;
  mergedPullRequests: number;
}

export interface GitHubProjectAnalyticsPage {
  availability: GitHubAvailability;
  linkedRepositories: number;
  verifiedRepositories: number;
  items: GitHubTaskContribution[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface GitHubAnalyticsData {
  githubProjectAnalytics: GitHubProjectAnalyticsPage;
}

export interface GitHubAnalyticsVariables {
  organizationId: string;
  projectId: string;
  after?: string | null;
}
