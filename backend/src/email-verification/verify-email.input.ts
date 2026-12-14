import { Field, InputType } from '@nestjs/graphql';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

@InputType()
export class VerifyEmailInput {
  @Field()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  token!: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password!: string;
}
