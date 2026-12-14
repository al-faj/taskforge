import { AiPlanningJobStatus } from '@prisma/client';

export const AI_PLANNER_QUEUE = 'ai-planner';
export const AI_JOB_REQUESTED_EVENT = 'AI_PLANNING_JOB_REQUESTED';
export const AI_GLOBAL_SCOPE_ID = 'global';
export const AI_USER_DAILY_LIMIT = 3;
export const AI_ORGANIZATION_DAILY_LIMIT = 5;
export const AI_DEFAULT_GLOBAL_DAILY_LIMIT = 100;
export const AI_PROVIDER_REQUEST_TIMEOUT_MS = 45_000;
export const AI_PROVIDER_TIMEOUT_MS = 47_000;
export const AI_JOB_LEASE_MS = 90_000;
export const AI_PROVIDER_REQUESTS_PER_MINUTE = 10;
export const AI_PROVIDER_INPUT_TOKENS_PER_MINUTE = 160_000;
export const AI_PROVIDER_INPUT_TOKEN_RESERVATION = 16_000;
export const AI_PROVIDER_MAX_OUTPUT_TOKENS = 32_000;
export const AI_N8N_WEBHOOK_PATH = '/webhook/taskforge-ai';
export const AI_N8N_VERIFY_PATH = '/internal/ai-planning/verify';
export const AI_N8N_MODEL = 'gemini-3.5-flash-lite';
export const AI_N8N_MAX_ENVELOPE_BYTES = 48 * 1024;
export const AI_N8N_MAX_BODY_BYTES = 32 * 1024;
export const AI_N8N_MAX_RESPONSE_BYTES = 160 * 1024;
export const AI_N8N_SIGNATURE_MAX_AGE_MS = 5 * 60_000;
export const AI_N8N_NONCE_TTL_MS = 10 * 60_000;
export const AI_SYNTHETIC_REQUIREMENT =
  'Generate a project plan for a fictional e-commerce application with product catalog, cart, checkout and order tracking.';

export const ACTIVE_AI_JOB_STATUSES = [
  AiPlanningJobStatus.PENDING,
  AiPlanningJobStatus.QUEUED,
  AiPlanningJobStatus.RUNNING,
] as const;

export function aiPlannerEnabled(): boolean {
  return (
    (process.env.AI_PLANNER_PROVIDER === 'mock' &&
      process.env.NODE_ENV !== 'production') ||
    isN8nEnabled(
      process.env.AI_PLANNER_PROVIDER,
      process.env.NODE_ENV,
      process.env.AI_N8N_PRODUCTION_ENABLED,
    )
  );
}

export function isN8nEnabled(
  mode: unknown,
  environment: unknown,
  productionEnabled: unknown,
): boolean {
  return (
    mode === 'n8n' &&
    (environment === 'development' ||
      environment === 'test' ||
      (environment === 'production' && productionEnabled === 'true'))
  );
}

export function utcBucketStart(now = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

const PACIFIC_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function pacificParts(date: Date): Record<string, number> {
  return Object.fromEntries(
    PACIFIC_DATE_FORMAT.formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
}

export function pacificBucketStart(now = new Date()): Date {
  const local = pacificParts(now);
  const utcGuess = Date.UTC(local.year!, local.month! - 1, local.day!);
  const renderedGuess = pacificParts(new Date(utcGuess));
  const offsetAtGuess =
    Date.UTC(
      renderedGuess.year!,
      renderedGuess.month! - 1,
      renderedGuess.day!,
      renderedGuess.hour!,
      renderedGuess.minute!,
      renderedGuess.second!,
    ) - utcGuess;
  return new Date(utcGuess - offsetAtGuess);
}

export function isCurrentPacificQuotaBucket(
  bucketStart: Date,
  now = new Date(),
): boolean {
  return bucketStart.getTime() === pacificBucketStart(now).getTime();
}

// Leave a conservative margin before Pacific midnight.
export const AI_PACIFIC_DISPATCH_MARGIN_MS = 120_000;

export function isSafePacificDispatchWindow(
  bucketStart: Date,
  now = new Date(),
): boolean {
  return (
    isCurrentPacificQuotaBucket(bucketStart, now) &&
    isCurrentPacificQuotaBucket(
      bucketStart,
      new Date(now.getTime() + AI_PACIFIC_DISPATCH_MARGIN_MS),
    )
  );
}
