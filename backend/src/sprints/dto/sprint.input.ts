import { Field, ID, InputType, Int } from '@nestjs/graphql';
import {
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

@InputType()
export class SprintScopeInput {
  @Field(() => ID)
  @IsUUID('4')
  organizationId!: string;

  @Field(() => ID)
  @IsUUID('4')
  projectId!: string;
}

@InputType()
export class SprintRefInput extends SprintScopeInput {
  @Field(() => ID)
  @IsUUID('4')
  sprintId!: string;
}

@InputType()
export class SprintDetailsInput extends SprintScopeInput {
  @Field()
  @IsString()
  @Length(1, 120)
  name!: string;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  goal?: string | null;

  @Field(() => Date)
  @Type(() => Date)
  @IsDate()
  startDate!: Date;

  @Field(() => Date)
  @Type(() => Date)
  @IsDate()
  endDate!: Date;
}

@InputType()
export class SprintUpdateInput extends SprintDetailsInput {
  @Field(() => ID)
  @IsUUID('4')
  sprintId!: string;

  @Field(() => Date)
  @Type(() => Date)
  @IsDate()
  expectedUpdatedAt!: Date;
}

@InputType()
export class SprintTaskInput extends SprintRefInput {
  @Field(() => ID)
  @IsUUID('4')
  taskId!: string;
}

@InputType()
export class SprintWorkspaceInput extends SprintScopeInput {
  @Field(() => ID, { nullable: true })
  @IsOptional()
  @IsUUID('4')
  sprintId?: string;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  page?: number;
}
