import { describe, expect, it, vi } from 'vitest';
import { AiPlanningQueueService } from './ai-planning-queue.service.js';

const payload = {
  jobId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
};

describe('AiPlanningQueueService', () => {
  it('uses an identifiers-only payload and deterministic queue ID', async () => {
    const add = vi.fn().mockResolvedValue({ id: `ai-planner-${payload.jobId}` });
    const queue = { getJob: vi.fn().mockResolvedValue(undefined), add, on: vi.fn() };
    const service = new AiPlanningQueueService(queue as never);

    await service.enqueue(payload);

    expect(add).toHaveBeenCalledWith('plan', payload, expect.objectContaining({
      jobId: `ai-planner-${payload.jobId}`,
      attempts: 3,
    }));
    expect(Object.keys(add.mock.calls[0]![1])).toEqual(['jobId', 'organizationId']);
  });

  it('deduplicates an existing runnable delivery', async () => {
    const existing = { getState: vi.fn().mockResolvedValue('waiting') };
    const queue = {
      getJob: vi.fn().mockResolvedValue(existing),
      add: vi.fn(),
      on: vi.fn(),
    };
    const service = new AiPlanningQueueService(queue as never);

    await expect(service.enqueue(payload)).resolves.toBe(existing);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('replaces a terminal BullMQ record when PostgreSQL still needs work', async () => {
    const existing = {
      getState: vi.fn().mockResolvedValue('completed'),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const replacement = { id: `ai-planner-${payload.jobId}` };
    const queue = {
      getJob: vi.fn().mockResolvedValue(existing),
      add: vi.fn().mockResolvedValue(replacement),
      on: vi.fn(),
    };
    const service = new AiPlanningQueueService(queue as never);

    await expect(service.enqueue(payload)).resolves.toBe(replacement);
    expect(existing.remove).toHaveBeenCalledOnce();
  });
});
