import { Field, ID, InputType, Int } from '@nestjs/graphql';
import { AiPlanningJobAction } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  Max,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import {
  HasNoControlCharacters,
  IsNotBlank,
} from '../../common/validation/input-validation.js';

@InputType()
export class CreateAiPlanningDraftInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters(true)
  @MaxLength(3_000)
  requirements!: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(131_072)
  document?: string;
}

@InputType()
export class UpdateAiPlanningDraftInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  draftId!: string;

  @Field(() => Int)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Field()
  @IsString()
  @MaxLength(131_072)
  document!: string;
}

@InputType()
export class ApproveAiPlanningDraftInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  draftId!: string;

  @Field(() => Int)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters()
  @MaxLength(128)
  idempotencyKey!: string;
}

@InputType()
export class ListAiPlanningDraftsInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => Int, { nullable: true, defaultValue: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  first?: number;
}

@InputType()
export class RequestAiPlanningJobInput {
  @Field(() => Boolean)
  @IsBoolean()
  privacyAcknowledged!: boolean;

  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  draftId!: string;

  @Field(() => Int)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Field(() => AiPlanningJobAction)
  @IsEnum(AiPlanningJobAction)
  action!: AiPlanningJobAction;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @HasNoControlCharacters(true)
  @MaxLength(2_000)
  instruction?: string;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters()
  @MaxLength(128)
  idempotencyKey!: string;
}

@InputType()
export class ListAiPlanningJobsInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => Int, { nullable: true, defaultValue: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  first?: number;
}

@InputType()
export class AiPlanningUsageInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;
}
