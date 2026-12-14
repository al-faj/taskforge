import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import {
  GitHubWebhookQueueService,
  isGitHubWebhookQueuePayload,
  type GitHubWebhookQueuePayload,
} from './github-webhook-queue.service.js';

describe('GitHub webhook queue', () => {
  const payload = {
    deliveryId: '11111111-1111-4111-8111-111111111111',
    organizationId: '22222222-2222-4222-8222-222222222222',
  };

  const queue = {
    add: vi.fn(),
    getJob: vi.fn(),
    on: vi.fn(),
  };

  const service = new GitHubWebhookQueueService(
    queue as unknown as Queue<GitHubWebhookQueuePayload>,
  );

  beforeEach(() => {
    queue.add.mockReset();
    queue.getJob.mockReset();
    queue.add.mockResolvedValue({ id: 'synthetic-job' });
  });

  it('accepts identifier-only payloads', () => {
    expect(isGitHubWebhookQueuePayload(payload)).toBe(true);
  });

  it.each([
    null,
    [],
    {},
    { ...payload, deliveryId: 'invalid' },
    { ...payload, organizationId: 'invalid' },
    { ...payload, raw: 'private-payload' },
    { ...payload, token: 'private-token' },
    { ...payload, repository: 'private-repository' },
  ])('rejects invalid queue payload %j', (input) => {
    expect(isGitHubWebhookQueuePayload(input)).toBe(false);
  });

  it('uses deterministic delivery-specific job identifiers', async () => {
    await service.enqueue(payload);
    await service.enqueue(payload);

    expect(queue.add).toHaveBeenCalledTimes(2);

    expect(queue.add).toHaveBeenCalledWith(
      'process-delivery',
      payload,
      expect.objectContaining({
        jobId: `github-webhook-${payload.deliveryId}`,
      }),
    );
  });

  it('configures bounded retries and job retention', async () => {
    await service.enqueue(payload);

    expect(queue.add).toHaveBeenCalledWith(
      'process-delivery',
      payload,
      expect.objectContaining({
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: {
          age: 86400,
          count: 10000,
        },
        removeOnFail: {
          age: 604800,
          count: 10000,
        },
      }),
    );
  });

  it('recreates a missing queue job', async () => {
    queue.getJob.mockResolvedValue(null);

    await expect(service.recover(payload)).resolves.toBe(true);

    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it.each(['waiting', 'active', 'delayed'])(
    'preserves an existing %s job',
    async (state) => {
      const job = {
        getState: vi.fn().mockResolvedValue(state),
        retry: vi.fn(),
      };

      queue.getJob.mockResolvedValue(job);

      await expect(service.recover(payload)).resolves.toBe(false);

      expect(job.retry).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it.each(['failed', 'completed'])(
    'recovers a terminal %s queue job',
    async (state) => {
      const job = {
        getState: vi.fn().mockResolvedValue(state),
        retry: vi.fn(),
      };

      queue.getJob.mockResolvedValue(job);

      await expect(service.recover(payload)).resolves.toBe(true);

      expect(job.retry).toHaveBeenCalledWith(state);
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('rejects extra private data before accessing Redis', async () => {
    const input = {
      ...payload,
      secret: 'synthetic-secret',
    };

    await expect(service.enqueue(input))
      .rejects.toThrow('Invalid GitHub webhook queue payload');

    expect(queue.add).not.toHaveBeenCalled();
  });
});
