import { Field, InputType } from '@nestjs/graphql';
import {
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  HasNoControlCharacters,
  IsUtf8ByteLength,
} from '../../common/validation/input-validation.js';

@InputType()
export class ForgotPasswordInput {
  @Field()
  @IsString()
  @IsEmail()
  @MaxLength(254)
  @HasNoControlCharacters()
  email!: string;
}

@InputType()
export class ResetPasswordInput {
  @Field()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  token!: string;

  @Field()
  @IsString()
  @MinLength(8)
  @IsUtf8ByteLength(8, 72)
  @HasNoControlCharacters()
  password!: string;
}
