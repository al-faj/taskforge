import { Field, ID, InputType, Int } from '@nestjs/graphql';
import { AnnouncementPriority } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

@InputType()
export class ProjectAnnouncementsInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => Int, { defaultValue: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  first = 20;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  after?: string;
}

@InputType()
export class CreateProjectAnnouncementInput {
  @Field(() => ID, { description: 'Client-generated UUID used for safe publication retries.' })
  @IsUUID('4')
  clientMutationId!: string;

  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field()
  @IsString()
  @MaxLength(120)
  title!: string;

  @Field()
  @IsString()
  @MaxLength(3000)
  body!: string;

  @Field(() => AnnouncementPriority, { defaultValue: AnnouncementPriority.NORMAL })
  @IsOptional()
  @IsEnum(AnnouncementPriority)
  priority: AnnouncementPriority = AnnouncementPriority.NORMAL;

  @Field(() => Boolean, { defaultValue: false })
  @IsOptional()
  @IsBoolean()
  pinned = false;

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  attachmentIds?: string[];

}

@InputType()
export class UpdateProjectAnnouncementInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => ID)
  @IsUUID()
  announcementId!: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  body?: string;

  @Field(() => AnnouncementPriority, { nullable: true })
  @IsOptional()
  @IsEnum(AnnouncementPriority)
  priority?: AnnouncementPriority;
}

@InputType()
export class SetProjectAnnouncementPinInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => ID)
  @IsUUID()
  announcementId!: string;

  @Field(() => Boolean)
  @IsBoolean()
  pinned!: boolean;
}

@InputType()
export class DeleteProjectAnnouncementInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  projectId!: string;

  @Field(() => ID)
  @IsUUID()
  announcementId!: string;
}
