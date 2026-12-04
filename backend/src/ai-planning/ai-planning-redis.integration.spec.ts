import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
  AI_PROVIDER_REQUESTS_PER_MINUTE,
} from './ai-planning.constants.js';
import { AiPlanningRedisService } from './ai-planning-redis.service.js';

const enabled = process.env.RUN_AI_PLANNING_SECURITY_REDIS_INTEGRATION === '1';

describe.skipIf(!enabled)(
  'AI planner isolated Redis security integration',
  () => {
    let service: AiPlanningRedisService;

    beforeAll(async () => {
      if (
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '56379' ||
        process.env.REDIS_TLS !== 'false' ||
        process.env.REDIS_USERNAME ||
        process.env.REDIS_PASSWORD ||
        process.env.REDIS_URL
      ) throw new Error('Unsafe AI security Redis integration target');
      service = new AiPlanningRedisService(
        new ConfigService({
          AI_PLANNER_PROVIDER: 'n8n',
          REDIS_TLS: 'false',
          REDIS_HOST: process.env.REDIS_HOST ?? '127.0.0.1',
          REDIS_PORT: process.env.REDIS_PORT ?? '6379',
          REDIS_USERNAME: process.env.REDIS_USERNAME,
          REDIS_PASSWORD: process.env.REDIS_PASSWORD,
        }),
      );
      await service.onModuleInit();
    });

    afterAll(() => service?.onModuleDestroy());

    it('atomically consumes a nonce once under a verification race', async () => {
      const nonce = randomBytes(16).toString('hex');
      const results = await Promise.all(
        Array.from({ length: 20 }, () => service.consumeNonce(nonce, 60_000)),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('atomically caps concurrent provider request and token reservations', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          service.reserveProviderRateLimit(
            AI_PROVIDER_REQUESTS_PER_MINUTE,
            AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
            AI_PROVIDER_INPUT_TOKEN_RESERVATION,
          ),
        ),
      );
      expect(results.filter(({ allowed }) => allowed)).toHaveLength(10);
      expect(results.filter(({ allowed }) => !allowed)).toHaveLength(10);
      expect(Math.max(...results.map(({ requests }) => requests))).toBe(10);
      expect(
        Math.max(
          ...results.map(({ reservedInputTokens }) => reservedInputTokens),
        ),
      ).toBe(160_000);
    });
  },
);
