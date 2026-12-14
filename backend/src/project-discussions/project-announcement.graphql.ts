import { Field, ID, ObjectType, registerEnumType } from '@nestjs/graphql';
import { AnnouncementPriority } from '@prisma/client';

registerEnumType(AnnouncementPriority, { name: 'AnnouncementPriority' });

@ObjectType()
export class ProjectAnnouncementAuthor {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;
}

@ObjectType()
export class ProjectAnnouncement {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  organizationId!: string;

  @Field(() => ID)
  projectId!: string;

  @Field(() => ID)
  authorId!: string;

  @Field()
  title!: string;

  @Field()
  body!: string;

  @Field(() => AnnouncementPriority)
  priority!: AnnouncementPriority;

  @Field()
  pinned!: boolean;

  @Field(() => ID, { nullable: true })
  editedById!: string | null;

  @Field(() => ID, { nullable: true })
  pinnedById!: string | null;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;

  @Field(() => ProjectAnnouncementAuthor)
  author!: ProjectAnnouncementAuthor;
}

@ObjectType()
export class ProjectAnnouncementPage {
  @Field(() => [ProjectAnnouncement])
  items!: ProjectAnnouncement[];

  @Field()
  hasMore!: boolean;

  @Field(() => String, { nullable: true })
  nextCursor!: string | null;
}
