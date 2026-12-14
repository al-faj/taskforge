import {
  Field,
  ID,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { SprintStatus, TaskStatus } from '@prisma/client';
import '../../tasks/entities/task.entity.js';

registerEnumType(SprintStatus, { name: 'SprintStatus' });

@ObjectType()
export class SprintSummary {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;

  @Field(() => String, { nullable: true })
  goal!: string | null;

  @Field(() => SprintStatus)
  status!: SprintStatus;

  @Field(() => Date)
  startDate!: Date;

  @Field(() => Date)
  endDate!: Date;

  @Field(() => Date, { nullable: true })
  startedAt!: Date | null;

  @Field(() => Date, { nullable: true })
  completedAt!: Date | null;

  @Field(() => Int, { nullable: true })
  baselineTaskCount!: number | null;

  @Field(() => Date)
  updatedAt!: Date;
}

@ObjectType()
export class SprintBoardTask {
  @Field(() => ID)
  taskId!: string;

  @Field()
  title!: string;

  @Field(() => TaskStatus)
  status!: TaskStatus;
}


@ObjectType()
export class SprintBurndownPoint {
  @Field(() => Date)
  at!: Date;

  @Field(() => Int)
  ideal!: number;

  @Field(() => Int, { nullable: true })
  actual!: number | null;
}

@ObjectType()
export class SprintVelocityPoint {
  @Field(() => ID)
  sprintId!: string;

  @Field()
  name!: string;

  @Field(() => Date)
  completedAt!: Date;

  @Field(() => Int)
  plannedTasks!: number;

  @Field(() => Int)
  completedTasks!: number;
}

@ObjectType()
export class SprintWorkspace {
  @Field(() => ID)
  projectId!: string;

  @Field()
  canManage!: boolean;

  @Field(() => ID, { nullable: true })
  activeSprintId!: string | null;

  @Field(() => [SprintSummary])
  sprints!: SprintSummary[];

  @Field()
  hasMore!: boolean;

  @Field(() => SprintSummary, { nullable: true })
  selectedSprint!: SprintSummary | null;

  @Field(() => [SprintBoardTask])
  board!: SprintBoardTask[];

  @Field(() => [SprintBoardTask])
  backlog!: SprintBoardTask[];

  @Field(() => Int)
  completedTasks!: number;

  @Field(() => Int)
  totalTasks!: number;

  @Field(() => Int)
  progress!: number;

  @Field()
  burndownHistoryAvailable!: boolean;

  @Field(() => [SprintBurndownPoint])
  burndown!: SprintBurndownPoint[];

  @Field(() => [SprintVelocityPoint])
  velocity!: SprintVelocityPoint[];

}
