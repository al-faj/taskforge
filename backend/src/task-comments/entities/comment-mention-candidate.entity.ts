import { Field, ID, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class CommentMentionCandidate {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;
}
