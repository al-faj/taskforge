import { Field, ID, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class CommentReportRecord {
  @Field(() => ID) id!: string;
  @Field(() => ID) commentId!: string;
  @Field(() => ID) reporterId!: string;
  @Field() reason!: string;
  @Field() contentPreview!: string;
  @Field() createdAt!: Date;
}
