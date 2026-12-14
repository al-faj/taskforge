import { Field, ID, ObjectType, registerEnumType } from '@nestjs/graphql';
import {
  GitHubAccountType,
  GitHubInstallationStatus,
  GitHubRepositorySelection,
  GitHubRepositoryStatus,
} from '@prisma/client';

registerEnumType(GitHubAccountType, { name: 'GitHubAccountType' });
registerEnumType(GitHubInstallationStatus, {
  name: 'GitHubInstallationStatus',
});
registerEnumType(GitHubRepositorySelection, {
  name: 'GitHubRepositorySelection',
});
registerEnumType(GitHubRepositoryStatus, { name: 'GitHubRepositoryStatus' });

@ObjectType()
export class GitHubConnectionStart {
  @Field()
  installationUrl!: string;

  @Field()
  expiresAt!: Date;
}

@ObjectType()
export class GitHubAuthorizationStart {
  @Field()
  authorizationUrl!: string;

  @Field()
  expiresAt!: Date;
}

@ObjectType()
export class GitHubRepositoryView {
  @Field(() => ID)
  id!: string;

  @Field()
  ownerLogin!: string;

  @Field()
  name!: string;

  @Field(() => String, { nullable: true })
  defaultBranch!: string | null;

  @Field()
  isPrivate!: boolean;

  @Field()
  isArchived!: boolean;

  @Field(() => GitHubRepositoryStatus)
  status!: GitHubRepositoryStatus;

  @Field(() => [ID])
  projectIds!: string[];
}

@ObjectType()
export class GitHubConnectionView {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  organizationId!: string;

  @Field()
  accountLogin!: string;

  @Field(() => GitHubAccountType)
  accountType!: GitHubAccountType;

  @Field(() => GitHubRepositorySelection)
  repositorySelection!: GitHubRepositorySelection;

  @Field(() => GitHubInstallationStatus)
  status!: GitHubInstallationStatus;

  @Field()
  lastVerifiedAt!: Date;

  @Field(() => Date, { nullable: true })
  disconnectedAt!: Date | null;

  @Field(() => [GitHubRepositoryView])
  repositories!: GitHubRepositoryView[];
}

@ObjectType()
export class GitHubReconnectStart {
  @Field()
  authorizationUrl!: string;

  @Field()
  expiresAt!: Date;

  @Field()
  installationId!: string;
}
