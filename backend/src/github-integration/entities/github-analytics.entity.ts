import {
  Field,
  ID,
  Int,
  ObjectType,
} from '@nestjs/graphql';

@ObjectType()
export class GitHubTaskContributionView {
  @Field(() => ID)
  taskId!: string;

  @Field(() => Int)
  commits!: number;

  @Field(() => Int)
  openPullRequests!: number;

  @Field(() => Int)
  draftPullRequests!: number;

  @Field(() => Int)
  closedPullRequests!: number;

  @Field(() => Int)
  mergedPullRequests!: number;
}

@ObjectType()
export class GitHubProjectAnalyticsPage {
  @Field(() => String)
  availability!: string;

  @Field(() => Int)
  linkedRepositories!: number;

  @Field(() => Int)
  verifiedRepositories!: number;

  @Field(() => [GitHubTaskContributionView])
  items!: GitHubTaskContributionView[];

  @Field(() => Boolean)
  hasMore!: boolean;

  @Field(() => ID, { nullable: true })
  nextCursor!: string | null;
}
