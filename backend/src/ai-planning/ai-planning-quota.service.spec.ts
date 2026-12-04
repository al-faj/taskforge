import { ConfigService } from '@nestjs/config';
import {
  AiQuotaReservationStatus,
  AiUsageScope,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';

const bucketStart = new Date('2026-12-04T00:00:00.000Z');

function setup(used = 0, reserved = 0) {
  const identities = [
    { scope: AiUsageScope.USER, scopeId: 'user-1' },
    { scope: AiUsageScope.ORGANIZATION, scopeId: 'org-1' },
    { scope: AiUsageScope.GLOBAL, scopeId: 'global' },
  ];
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue(
      identities.map((identity) => ({ ...identity, usedRequests: used, reservedRequests: reserved })),
    ),
    aiUsageBucket: {
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    aiPlanningJob: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const service = new AiPlanningQuotaService(
    new ConfigService({ AI_PLANNER_GLOBAL_DAILY_LIMIT: '10' }),
  );
  return { service, tx };
}

describe('AiPlanningQuotaService', () => {
  it('reserves user, organization and global capacity atomically', async () => {
    const { service, tx } = setup();
    await service.reserve(tx as never, 'user-1', 'org-1', bucketStart);

    expect(tx.aiUsageBucket.update).toHaveBeenCalledTimes(3);
    expect(tx.aiUsageBucket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          reservedRequests: { increment: 1 },
          inFlight: { increment: 1 },
        },
      }),
    );
  });

  it('enforces the user limit before changing any counters', async () => {
    const { service, tx } = setup(3, 0);
    await expect(
      service.reserve(tx as never, 'user-1', 'org-1', bucketStart),
    ).rejects.toThrow('AI planner user daily limit reached');
    expect(tx.aiUsageBucket.update).not.toHaveBeenCalled();
  });

  it.each([
    [AiUsageScope.ORGANIZATION, 5, 'organization'],
    [AiUsageScope.GLOBAL, 10, 'global'],
  ] as const)(
    'enforces the %s hard limit before changing counters',
    async (scope, usedRequests, message) => {
      const { service, tx } = setup();
      tx.$queryRaw.mockResolvedValue([
        { scope: AiUsageScope.USER, scopeId: 'user-1', usedRequests: 0, reservedRequests: 0 },
        {
          scope: AiUsageScope.ORGANIZATION,
          scopeId: 'org-1',
          usedRequests: scope === AiUsageScope.ORGANIZATION ? usedRequests : 0,
          reservedRequests: 0,
        },
        {
          scope: AiUsageScope.GLOBAL,
          scopeId: 'global',
          usedRequests: scope === AiUsageScope.GLOBAL ? usedRequests : 0,
          reservedRequests: 0,
        },
      ]);

      await expect(
        service.reserve(tx as never, 'user-1', 'org-1', bucketStart),
      ).rejects.toThrow(`AI planner ${message} daily limit reached`);
      expect(tx.aiUsageBucket.update).not.toHaveBeenCalled();
    },
  );

  it('settles against the persisted reservation bucket after rollover', async () => {
    const { service, tx } = setup();
    const job = {
      id: 'job-1',
      organizationId: 'org-1',
      requestedById: 'user-1',
      quotaBucketStart: bucketStart,
      reservationStatus: AiQuotaReservationStatus.RESERVED,
    };
    await service.finish(tx as never, job, 'settle', 7, 11);

    expect(tx.$queryRaw).toHaveBeenCalledWith(
      expect.objectContaining({ values: expect.arrayContaining([bucketStart]) }),
    );
    expect(tx.aiUsageBucket.updateMany).toHaveBeenCalledTimes(3);
    expect(tx.aiUsageBucket.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          usedRequests: { increment: 1 },
          inputTokens: { increment: 7 },
          outputTokens: { increment: 11 },
        }),
      }),
    );
  });

  it('does not double settle an already finalized reservation', async () => {
    const { service, tx } = setup();
    await expect(service.finish(tx as never, {
      id: 'job-1',
      organizationId: 'org-1',
      requestedById: 'user-1',
      quotaBucketStart: bucketStart,
      reservationStatus: AiQuotaReservationStatus.SETTLED,
    }, 'settle')).resolves.toBe(false);
    expect(tx.aiUsageBucket.updateMany).not.toHaveBeenCalled();
  });
});
