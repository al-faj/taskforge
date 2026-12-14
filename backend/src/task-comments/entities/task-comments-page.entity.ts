import { Field, ObjectType } from '@nestjs/graphql';
import { TaskComment } from './task-comment.entity.js';

@ObjectType()
export class TaskCommentsPage {
  @Field(() => [TaskComment])
  items!: TaskComment[];

  // Root messages of replies can be older than the current page. Provide
  // bounded, authorized previews so the UI never guesses a reply recipient.
  @Field(() => [TaskComment])
  parents!: TaskComment[];

  @Field(() => String, { nullable: true })
  nextCursor!: string | null;

  @Field()
  hasMore!: boolean;
}
