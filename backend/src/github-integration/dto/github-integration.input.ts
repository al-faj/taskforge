import { Field, ID, InputType } from '@nestjs/graphql';
import { IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import {
  HasNoControlCharacters,
  IsNotBlank,
} from '../../common/validation/input-validation.js';

const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const GITHUB_ID_PATTERN = /^[1-9]\d{0,19}$/;
const OAUTH_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;

@InputType()
export class PrepareGitHubAuthorizationInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field()
  @IsString()
  @Length(43, 43)
  @Matches(STATE_PATTERN)
  state!: string;

  @Field()
  @IsString()
  @Matches(GITHUB_ID_PATTERN)
  installationId!: string;
}

@InputType()
export class CompleteGitHubConnectionInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field()
  @IsString()
  @Length(43, 43)
  @Matches(STATE_PATTERN)
  state!: string;

  @Field()
  @IsString()
  @Matches(GITHUB_ID_PATTERN)
  installationId!: string;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters()
  @MaxLength(512)
  @Matches(OAUTH_CODE_PATTERN)
  code!: string;
}

@InputType()
export class GitHubProjectRepositoryInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => ID)
  @IsUUID()
  repositoryId!: string;
}
