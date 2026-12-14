import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type {
  GitHubWebhookRecoveryService,
} from './github-webhook-recovery.service.js';
import {
  GitHubWebhookRecoveryScheduler,
} from './github-webhook-recovery.scheduler.js';

describe('GitHub recovery scheduler', () => {
  const recovery = {
    runOnce: vi.fn(),
  };

  let scheduler: GitHubWebhookRecoveryScheduler;

  beforeEach(() => {
    vi.useFakeTimers();

    recovery.runOnce.mockReset();
    recovery.runOnce.mockResolvedValue({});

    scheduler = new GitHubWebhookRecoveryScheduler(
      recovery as unknown as GitHubWebhookRecoveryService,
    );
  });

  afterEach(async () => {
    await scheduler.onModuleDestroy();
    vi.useRealTimers();
  });

  it('runs periodically after startup', async () => {
    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(1);

    expect(recovery.runOnce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(2);
  });

  it('continues after a failed recovery cycle', async () => {
    recovery.runOnce.mockRejectedValueOnce(
      new Error('synthetic-sensitive-error'),
    );

    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(2);
  });

  it('stops scheduling after shutdown', async () => {
    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(1);

    await scheduler.onModuleDestroy();

    await vi.advanceTimersByTimeAsync(180_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(1);
  });

  it('handles a hung recovery cycle during shutdown', async () => {
    let complete!: () => void;

    recovery.runOnce.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );

    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(1);

    const shutdown = scheduler.onModuleDestroy();

    await vi.advanceTimersByTimeAsync(5_000);

    await expect(shutdown).resolves.toBeUndefined();

    complete();

    await vi.advanceTimersByTimeAsync(120_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(1);
  });

  it('does not create overlapping recovery cycles', async () => {
    let complete!: () => void;

    recovery.runOnce.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );

    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(180_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(1);

    complete();

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(recovery.runOnce).toHaveBeenCalledTimes(2);
  });
});
