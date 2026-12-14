import { Field, ID, InputType } from '@nestjs/graphql';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { HasNoControlCharacters } from '../../common/validation/input-validation.js';

@InputType()
export class UpdateMemberDesignationInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  userId!: string;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @HasNoControlCharacters()
  designation!: string | null;
}
