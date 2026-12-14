import { Field, ID, InputType, Int, ObjectType } from '@nestjs/graphql';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

@ObjectType()
export class GeneralMessageAuthor {
  @Field(() => ID)
  id!: string;
  @Field()
  name!: string;
}

@ObjectType()
export class ProjectGeneralMentionCandidate {
  @Field(() => ID)
  id!: string;
  @Field()
  name!: string;
}

@ObjectType()
export class ProjectGeneralMessage {
  @Field(() => ID)
  id!: string;
  @Field(() => ID)
  organizationId!: string;
  @Field(() => ID)
  projectId!: string;
  @Field(() => ID)
  authorId!: string;
  @Field()
  content!: string;
  @Field(() => Date)
  createdAt!: Date;
  @Field(() => Date)
  updatedAt!: Date;
  @Field(() => Date, { nullable: true })
  deletedAt!: Date | null;
  @Field(() => Date, { nullable: true })
  pinnedAt!: Date | null;
  @Field(() => ID, { nullable: true })
  parentId!: string | null;
  @Field(() => [ID])
  mentionedUserIds!: string[];
  @Field(() => Int)
  replyCount!: number;
  @Field(() => GeneralMessageAuthor)
  author!: GeneralMessageAuthor;
}

@ObjectType()
export class ProjectGeneralMessagePage {
  @Field(() => [ProjectGeneralMessage])
  items!: ProjectGeneralMessage[];
  @Field(() => Boolean)
  hasMore!: boolean;
  @Field(() => String, { nullable: true })
  nextCursor!: string | null;
}

@InputType()
export class ProjectGeneralMessagesInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;
  @Field(() => ID)
  @IsUUID()
  projectId!: string;
  @Field(() => Int, { defaultValue: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  first = 30;
  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  after?: string;
  @Field(() => ID, { nullable: true })
  @IsOptional()
  @IsUUID()
  parentMessageId?: string;
}

@InputType()
export class CreateProjectGeneralMessageInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;
  @Field(() => ID)
  @IsUUID()
  projectId!: string;
  @Field()
  @IsString()
  @MaxLength(5000)
  content!: string;
  @Field(() => ID, { nullable: true })
  @IsOptional()
  @IsUUID()
  parentId?: string;
  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  mentionedUserIds?: string[];
  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  attachmentIds?: string[];

}
