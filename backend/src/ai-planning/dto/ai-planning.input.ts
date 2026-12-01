import { Field, ID, InputType, Int } from '@nestjs/graphql';
import {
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
