import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('runtime tuning', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('adds conservative Prisma pool limits without exposing or replacing credentials', async () => {
    vi.stubEnv('DATABASE_CONNECTION_LIMIT', '1');
    vi.stubEnv('DATABASE_POOL_TIMEOUT_SECONDS', '8');
    const { withDatabasePoolLimits } = await import('./runtime-tuning.js');

    const result = new URL(
      withDatabasePoolLimits(
        'postgresql://user:secret@db.example/taskforge?sslmode=require',
      ),
    );

    expect(result.username).toBe('user');
    expect(result.password).toBe('secret');
    expect(result.searchParams.get('sslmode')).toBe('require');
    expect(result.searchParams.get('connection_limit')).toBe('1');
    expect(result.searchParams.get('pool_timeout')).toBe('8');
  });

  it('preserves explicit provider pool settings', async () => {
    const { withDatabasePoolLimits } = await import('./runtime-tuning.js');
    const result = new URL(
      withDatabasePoolLimits(
        'postgresql://db.example/taskforge?connection_limit=5&pool_timeout=20',
      ),
    );

    expect(result.searchParams.get('connection_limit')).toBe('5');
    expect(result.searchParams.get('pool_timeout')).toBe('20');
  });
});

describe('deployment runtime profiles', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('preserves standalone runtime defaults', async () => {
    vi.stubEnv('TASKFORGE_COMBINED', 'false');
    vi.stubEnv('DATABASE_CONNECTION_LIMIT', undefined);
    vi.stubEnv('DATABASE_POOL_TIMEOUT_SECONDS', undefined);
    vi.stubEnv('WORKER_DRAIN_DELAY_SECONDS', undefined);
    vi.stubEnv('OUTBOX_POLL_INTERVAL_MS', undefined);

    const { runtimeTuning, withDatabasePoolLimits } =
      await import('./runtime-tuning.js');

    const url = 'postgresql://db.example/taskforge';

    expect(withDatabasePoolLimits(url)).toBe(url);
    expect(runtimeTuning.workerDrainDelaySeconds).toBe(5);
    expect(runtimeTuning.workerStalledIntervalMs).toBe(30000);
    expect(runtimeTuning.outboxPollIntervalMs).toBe(1000);
  });

  it('uses constrained defaults in combined mode', async () => {
    vi.stubEnv('TASKFORGE_COMBINED', 'true');
    vi.stubEnv('DATABASE_CONNECTION_LIMIT', undefined);
    vi.stubEnv('DATABASE_POOL_TIMEOUT_SECONDS', undefined);
    vi.stubEnv('WORKER_DRAIN_DELAY_SECONDS', undefined);
    vi.stubEnv('OUTBOX_POLL_INTERVAL_MS', undefined);

    const { runtimeTuning, withDatabasePoolLimits } =
      await import('./runtime-tuning.js');

    const url = new URL(
      withDatabasePoolLimits('postgresql://db.example/taskforge'),
    );

    expect(url.searchParams.get('connection_limit')).toBe('1');
    expect(url.searchParams.get('pool_timeout')).toBe('10');
    expect(runtimeTuning.workerDrainDelaySeconds).toBe(180);
    expect(runtimeTuning.workerStalledIntervalMs).toBe(60000);
    expect(runtimeTuning.outboxPollIntervalMs).toBe(15000);
  });

  it('reads runtime settings after module import', async () => {
    const { runtimeTuning } =
      await import('./runtime-tuning.js');

    vi.stubEnv('OUTBOX_POLL_INTERVAL_MS', '20000');

    expect(runtimeTuning.outboxPollIntervalMs).toBe(20000);
  });

  it.each([
    { combined: 'false', drainDelay: 5, stalledInterval: 30_000 },
    { combined: 'true', drainDelay: 180, stalledInterval: 60_000 },
  ])('applies the runtime profile to both email workers (combined=$combined)', async ({
    combined,
    drainDelay,
    stalledInterval,
  }) => {
    vi.stubEnv('TASKFORGE_COMBINED', combined);
    vi.stubEnv('WORKER_DRAIN_DELAY_SECONDS', undefined);
    const { PasswordRecoveryProcessor } =
      await import('../auth/password-recovery.processor.js');
    const { EmailVerificationProcessor } =
      await import('../email-verification/email-verification.processor.js');

    for (const processor of [PasswordRecoveryProcessor, EmailVerificationProcessor]) {
      expect(Reflect.getMetadata('bullmq:worker_metadata', processor)).toMatchObject({
        concurrency: 2,
        drainDelay,
        stalledInterval,
        limiter: { max: 20, duration: 60_000 },
      });
    }
  });

  it('rejects invalid runtime limits by using safe defaults', async () => {
    vi.stubEnv('TASKFORGE_COMBINED', 'true');
    vi.stubEnv('DATABASE_CONNECTION_LIMIT', '999');
    vi.stubEnv('WORKER_DRAIN_DELAY_SECONDS', '-1');
    vi.stubEnv('OUTBOX_POLL_INTERVAL_MS', '0');

    const { runtimeTuning } =
      await import('./runtime-tuning.js');

    expect(runtimeTuning.databaseConnectionLimit).toBe(1);
    expect(runtimeTuning.workerDrainDelaySeconds).toBe(180);
    expect(runtimeTuning.outboxPollIntervalMs).toBe(15000);
  });
});
