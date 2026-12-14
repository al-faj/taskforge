import {
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubApiError } from './github-api.client.js';
import type {
  GitHubReconciliationService,
} from './github-reconciliation.service.js';
import {
  GitHubReconciliationScheduler,
} from './github-reconciliation.scheduler.js';

describe('GitHub reconciliation scheduling', () => {
  const prisma = {
    gitHubInstallation: {
      findMany: vi.fn(),
    },
  };

  const config = {
    get: vi.fn(),
  };

  const reconciliation = {
    reconcile: vi.fn(),
  };

  const rows = [
    { id: 'installation-a', organizationId: 'tenant-a' },
    { id: 'installation-b', organizationId: 'tenant-b' },
  ];

  let scheduler: GitHubReconciliationScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();

    config.get.mockReturnValue('true');

    prisma.gitHubInstallation.findMany
      .mockResolvedValue(rows);

    reconciliation.reconcile
      .mockResolvedValue('verified');

    scheduler = new GitHubReconciliationScheduler(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService,
      reconciliation as unknown as GitHubReconciliationService,
    );
  });

  afterEach(async () => {
    await scheduler.onModuleDestroy();
    vi.useRealTimers();
  });

  it('verifies bounded batches of stale active installations', async () => {
    await scheduler.runOnce();

    expect(prisma.gitHubInstallation.findMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        take: 5,
        where: expect.objectContaining({
          status: 'ACTIVE',
          lastVerifiedAt: {
            lte: expect.any(Date),
          },
        }),
      }));

    expect(reconciliation.reconcile)
      .toHaveBeenCalledWith('tenant-a', 'installation-a');

    expect(reconciliation.reconcile)
      .toHaveBeenCalledTimes(2);
  });

  it('does not access providers when disabled', async () => {
    config.get.mockReturnValue('false');

    await scheduler.runOnce();

    expect(reconciliation.reconcile)
      .not.toHaveBeenCalled();
  });

  it('honors provider rate-limit backoff', async () => {
    reconciliation.reconcile.mockRejectedValueOnce(
      new GitHubApiError('RATE_LIMITED', 120),
    );

    await scheduler.runOnce();
    await scheduler.runOnce();

    expect(reconciliation.reconcile)
      .toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(120_001);
    await scheduler.runOnce();

    expect(reconciliation.reconcile)
      .toHaveBeenCalledTimes(3);
  });

  it('prevents overlapping cycles', async () => {
    await Promise.all([
      scheduler.runOnce(),
      scheduler.runOnce(),
    ]);

    expect(prisma.gitHubInstallation.findMany)
      .toHaveBeenCalledTimes(1);
  });

  it('starts and stops periodic reconciliation', async () => {
    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(reconciliation.reconcile)
      .toHaveBeenCalledTimes(2);

    await scheduler.onModuleDestroy();

    await vi.advanceTimersByTimeAsync(180_000);

    expect(reconciliation.reconcile)
      .toHaveBeenCalledTimes(2);
  });
});
