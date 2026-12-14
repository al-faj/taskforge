import { Field, InputType } from '@nestjs/graphql';
import {
  IsString,
  IsNotEmpty,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  HasNoControlCharacters,
  IsNotBlank,
  IsUtf8ByteLength,
} from '../../common/validation/input-validation.js';

@InputType()
export class UpdateProfileInput {
  @Field()
  @IsString()
  @IsNotBlank()
  @Matches(/^[\p{L}\p{M}]+(?: +[\p{L}\p{M}]+)*$/u)
  @MaxLength(60)
  name!: string;
}

@InputType()
export class ChangePasswordInput {
  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  currentPassword!: string;

  @Field()
  @IsString()
  @MinLength(8)
  @IsUtf8ByteLength(8, 72)
  @HasNoControlCharacters()
  newPassword!: string;
}

@InputType()
export class SignOutAllDevicesInput {
  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password!: string;
}
