const STARTUP_CLEANUP_TIMEOUT_MS = 3_000;

const SAFE_ERROR_CODES = new Set([
  'EACCES',
  'EADDRINUSE',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'P1000',
  'P1001',
  'P1002',
  'P1003',
  'P1011',
  'P1017',
]);

const SAFE_OPERATIONS = new Set([
  'PostgreSQL connection',
  'Redis cache connection',
  'Worker health Redis connection',
  'Worker heartbeat Redis connection',
]);

type StartupFailureDiagnostic = {
  failure_category:
    | 'dependency_timeout'
    | 'dependency_unavailable'
    | 'listener_failure'
    | 'startup_failure';
  error_code?: string;
  operation?: string;
  timeout_ms?: number;
};

type ClosableApplication = {
  close(): Promise<unknown>;
};

type StartupLogger = {
  fatal(message: unknown): void;
  warn(message: unknown): void;
  log(message: unknown): void;
};

type ExitProcess = (code: number) => void;

function objectField(error: unknown, key: string): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  try {
    return (error as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

export function startupFailureDiagnostic(
  error: unknown,
): StartupFailureDiagnostic {
  const name = objectField(error, 'name');
  const operation = objectField(error, 'operation');
  const timeoutMs = objectField(error, 'timeoutMs');

  if (
    name === 'StartupTimeoutError' &&
    typeof operation === 'string' &&
    SAFE_OPERATIONS.has(operation) &&
    typeof timeoutMs === 'number' &&
    Number.isSafeInteger(timeoutMs) &&
    timeoutMs > 0
  ) {
    return {
      failure_category: 'dependency_timeout',
      operation,
      timeout_ms: timeoutMs,
    };
  }

  const code = objectField(error, 'code') ?? objectField(error, 'errorCode');
  if (typeof code === 'string' && SAFE_ERROR_CODES.has(code)) {
    return {
      failure_category:
        code === 'EACCES' || code === 'EADDRINUSE'
          ? 'listener_failure'
          : 'dependency_unavailable',
      error_code: code,
    };
  }

  if (name === 'PrismaClientInitializationError') {
    return { failure_category: 'dependency_unavailable' };
  }

  return { failure_category: 'startup_failure' };
}

async function closeWithinDeadline(
  app: ClosableApplication,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Startup cleanup deadline exceeded')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function terminateAfterStartupFailure(options: {
  app?: ClosableApplication;
  error: unknown;
  logger: StartupLogger;
  exit?: ExitProcess;
  cleanupTimeoutMs?: number;
  processName?: 'api' | 'worker' | 'ai-verifier';
}): Promise<void> {
  const {
    app,
    error,
    logger,
    exit = (code: number) => process.exit(code),
    cleanupTimeoutMs = STARTUP_CLEANUP_TIMEOUT_MS,
    processName = 'api',
  } = options;

  try {
    try {
      logger.fatal({
        event: `${processName}.startup.failed`,
        message: 'Application failed to start',
        ...startupFailureDiagnostic(error),
      });
    } catch {
      // Logging must never prevent process termination.
    }

    if (app) {
      try {
        await closeWithinDeadline(app, cleanupTimeoutMs);
        logger.log({
          event: `${processName}.startup.cleanup.completed`,
          message: 'Startup cleanup completed',
        });
      } catch {
        try {
          logger.warn({
            event: `${processName}.startup.cleanup.timed_out`,
            message: 'Startup cleanup did not complete before the deadline',
            timeout_ms: cleanupTimeoutMs,
          });
        } catch {
          // Logging must never prevent process termination.
        }
      }
    }
  } finally {
    exit(1);
  }
}
