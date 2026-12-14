import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiPlanningQueueService } from './ai-planning-queue.service.js';

const enabled = process.env.RUN_AI_PLANNING_REDIS_INTEGRATION === '1';

describe.skipIf(!enabled)('AI planner isolated Redis queue integration', () => {
  let connection: Redis;
  let queue: Queue;
  let service: AiPlanningQueueService;

  beforeAll(() => {
    if (
      process.env.REDIS_HOST !== '127.0.0.1' ||
      process.env.REDIS_PORT !== '56379' ||
      process.env.REDIS_USERNAME ||
      process.env.REDIS_PASSWORD
    ) {
      throw new Error('Unsafe AI Redis integration target');
    }
    connection = new Redis({
      host: process.env.REDIS_HOST ?? '127.0.0.1',
      port: Number(process.env.REDIS_PORT ?? 6379),
      username: process.env.REDIS_USERNAME,
      password: process.env.REDIS_PASSWORD,
      maxRetriesPerRequest: null,
    });
    queue = new Queue(`ai-planner-integration-${randomUUID()}`, { connection });
    service = new AiPlanningQueueService(queue);
  });

  afterAll(async () => {
    await queue?.obliterate({ force: true });
    await queue?.close();
    await connection?.quit();
  });

  it('deduplicates identifiers-only jobs using ai-planner-{jobId}', async () => {
    const payload = {
      jobId: randomUUID(),
      organizationId: randomUUID(),
    };
    const first = await service.enqueue(payload);
    const duplicate = await service.enqueue(payload);

    expect(first.id).toBe(`ai-planner-${payload.jobId}`);
    expect(duplicate.id).toBe(first.id);
    expect((await queue.getJobs()).filter(({ id }) => id === first.id)).toHaveLength(1);
    expect(first.data).toEqual(payload);
  });

  it('recreates a lost job with the same deterministic ID', async () => {
    const payload = {
      jobId: randomUUID(),
      organizationId: randomUUID(),
    };
    const first = await service.enqueue(payload);
    await first.remove();
    expect(await service.hasRunnableJob(payload.jobId)).toBe(false);

    const recovered = await service.enqueue(payload);
    expect(recovered.id).toBe(`ai-planner-${payload.jobId}`);
    expect(await service.hasRunnableJob(payload.jobId)).toBe(true);
  });
});
