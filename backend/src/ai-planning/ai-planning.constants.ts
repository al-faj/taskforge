import { AiPlanningJobStatus } from '@prisma/client';

export const AI_PLANNER_QUEUE = 'ai-planner';
export const AI_JOB_REQUESTED_EVENT = 'AI_PLANNING_JOB_REQUESTED';
export const AI_GLOBAL_SCOPE_ID = 'global';
export const AI_USER_DAILY_LIMIT = 3;
export const AI_ORGANIZATION_DAILY_LIMIT = 5;
export const AI_DEFAULT_GLOBAL_DAILY_LIMIT = 100;
export const AI_PROVIDER_TIMEOUT_MS = 20_000;
export const AI_JOB_LEASE_MS = 60_000;

export const ACTIVE_AI_JOB_STATUSES = [
  AiPlanningJobStatus.PENDING,
  AiPlanningJobStatus.QUEUED,
  AiPlanningJobStatus.RUNNING,
] as const;

export function aiPlannerEnabled(): boolean {
  return process.env.AI_PLANNER_PROVIDER === 'mock';
}

export function utcBucketStart(now = new Date()): Date {
  return new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ));
}
