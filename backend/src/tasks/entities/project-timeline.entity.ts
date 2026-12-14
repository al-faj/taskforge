import { Field, ID, Int, ObjectType } from '@nestjs/graphql';
import { TaskPriority, TaskStatus } from '@prisma/client';

@ObjectType()
export class ProjectTimelineTask {
  @Field(() => ID) id!: string;
  @Field(() => ID, { nullable: true }) parentId!: string | null;
  @Field() title!: string;
  @Field(() => TaskStatus) status!: TaskStatus;
  @Field(() => TaskPriority) priority!: TaskPriority;
  @Field(() => ID, { nullable: true }) assigneeId!: string | null;
  @Field(() => Date, { nullable: true }) startDate!: Date | null;
  @Field(() => Date, { nullable: true }) dueDate!: Date | null;
  @Field(() => Int) progress!: number;
}

@ObjectType()
export class ProjectTimelineDependency {
  @Field(() => ID) taskId!: string;
  @Field(() => ID) blockingTaskId!: string;
}

@ObjectType()
export class ProjectTimeline {
  @Field(() => ID) projectId!: string;
  @Field() archived!: boolean;
  @Field() canEditSchedule!: boolean;
  @Field(() => Int) progress!: number;
  @Field(() => [ProjectTimelineTask]) tasks!: ProjectTimelineTask[];
  @Field(() => [ProjectTimelineDependency])
  dependencies!: ProjectTimelineDependency[];
}
