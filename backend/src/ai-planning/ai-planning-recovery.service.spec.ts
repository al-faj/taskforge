import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AiPlanningProcessorService } from './ai-planning-processor.service.js';
import type { AiPlanningQueueService } from './ai-planning-queue.service.js';
import { AiPlanningRecoveryService } from './ai-planning-recovery.service.js';

describe('AI planning recovery failure isolation', () => {
  it('continues recovering other jobs when one job fails', async () => {
    const failed = { id: 'job-1', organizationId: 'org-1' };
    const healthy = { id: 'job-2', organizationId: 'org-2' };

    const findMany = vi.fn()
      .mockResolvedValueOnce([failed, healthy])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const recoverExpired = vi.fn()
      .mockRejectedValueOnce(new Error('Synthetic failure'))
      .mockResolvedValueOnce(undefined);

    const prisma = {
      aiPlanningJob: { findMany },
    } as unknown as PrismaService;

    const processor = {
      recoverExpired,
    } as unknown as AiPlanningProcessorService;

    const queue = {} as AiPlanningQueueService;

    const recovery = new AiPlanningRecoveryService(
      prisma, queue, processor,
    );

    try {
      await recovery.scan();

      expect(recoverExpired).toHaveBeenCalledTimes(2);
      expect(recoverExpired).toHaveBeenCalledWith('job-2', 'org-2');
      expect(findMany).toHaveBeenCalledTimes(3);
    } finally {
      await recovery.onModuleDestroy();
    }
  });
});
