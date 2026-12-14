import { Field, ID, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import {
  AiPlanningDraftStatus,
  AiPlanningJobAction,
  AiPlanningJobStatus,
  AiQuotaReservationStatus,
  AiUsageScope,
} from '@prisma/client';

registerEnumType(AiPlanningDraftStatus, { name: 'AiPlanningDraftStatus' });
registerEnumType(AiPlanningJobAction, { name: 'AiPlanningJobAction' });
registerEnumType(AiPlanningJobStatus, { name: 'AiPlanningJobStatus' });
registerEnumType(AiQuotaReservationStatus, { name: 'AiQuotaReservationStatus' });
registerEnumType(AiUsageScope, { name: 'AiUsageScope' });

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

  @Field(() => Date, { nullable: true })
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

@ObjectType()
export class AiPlanningJobView {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  organizationId!: string;

  @Field(() => ID)
  projectId!: string;

  @Field(() => ID)
  draftId!: string;

  @Field(() => ID)
  requestedById!: string;

  @Field(() => AiPlanningJobAction)
  action!: AiPlanningJobAction;

  @Field(() => AiPlanningJobStatus)
  status!: AiPlanningJobStatus;

  @Field(() => AiQuotaReservationStatus)
  reservationStatus!: AiQuotaReservationStatus;

  @Field(() => Int)
  baseVersion!: number;

  @Field(() => Int, { nullable: true })
  resultVersion?: number | null;

  @Field(() => String, { nullable: true })
  errorCode?: string | null;

  @Field(() => Date, { nullable: true })
  cancelRequestedAt?: Date | null;

  @Field(() => Date, { nullable: true })
  startedAt?: Date | null;

  @Field(() => Date, { nullable: true })
  completedAt?: Date | null;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;
}

@ObjectType()
export class AiPlanningUsageView {
  @Field(() => AiUsageScope)
  scope!: AiUsageScope;

  @Field(() => Int)
  limit!: number;

  @Field(() => Int)
  usedRequests!: number;

  @Field(() => Int)
  reservedRequests!: number;

  @Field(() => Int)
  inFlight!: number;

  @Field(() => Int)
  inputTokens!: number;

  @Field(() => Int)
  outputTokens!: number;

  @Field()
  bucketStart!: Date;
}
