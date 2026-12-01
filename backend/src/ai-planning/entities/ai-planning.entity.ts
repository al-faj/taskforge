import { Field, ID, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { AiPlanningDraftStatus } from '@prisma/client';

registerEnumType(AiPlanningDraftStatus, { name: 'AiPlanningDraftStatus' });

@ObjectType()
export class AiPlanningDraftView {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  organizationId!: string;

  @Field(() => ID)
  projectId!: string;

  @Field(() => ID)
  createdById!: string;

  @Field(() => AiPlanningDraftStatus)
  status!: AiPlanningDraftStatus;

  @Field()
  requirements!: string;

  @Field(() => Int)
  currentVersion!: number;

  @Field()
  document!: string;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;

  @Field({ nullable: true })
  approvedAt?: Date | null;
}

@ObjectType()
export class AiDraftApproval {
  @Field(() => ID)
  draftId!: string;

  @Field(() => [ID])
  taskIds!: string[];

  @Field()
  alreadyApproved!: boolean;
}
