import { setTimeout as sleep } from 'node:timers/promises';
import { withStartupTimeout } from '../common/startup-timeout.js';

const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 10_000;
const INITIAL_BACKOFF_MS = 1_000;

function isRetryableConnectionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const candidate = error as {
    code?: unknown;
    errorCode?: unknown;
  };

  const code = candidate.code ?? candidate.errorCode;

  return code === 'P1001' || code === 'P1002';
}

export async function connectDatabaseAtStartup(
  connect: () => Promise<void>,
  wait: (milliseconds: number) => Promise<unknown> = sleep,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      await withStartupTimeout(
        'PostgreSQL connection',
        connect(),
        ATTEMPT_TIMEOUT_MS,
      );

      return;
    } catch (error) {
      // A timeout does not cancel the underlying connection.
      // Never retry an application-level timeout.
      if (
        attempt === MAX_ATTEMPTS ||
        !isRetryableConnectionError(error)
      ) {
        throw error;
      }

      await wait(INITIAL_BACKOFF_MS * 2 ** (attempt - 1));
    }
  }
}
