import { Field, ID, InputType, Int } from '@nestjs/graphql';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  HasNoControlCharacters,
} from '../common/validation/input-validation.js';

@InputType()
export class GlobalSearchInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @HasNoControlCharacters()
  search!: string;

  @Field(() => Int, {
    nullable: true,
    defaultValue: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 10;

  @Field(() => Int, {
    nullable: true,
    defaultValue: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  offset?: number = 0;
}
