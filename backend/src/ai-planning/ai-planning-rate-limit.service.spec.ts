import { describe, expect, it, vi } from 'vitest';
import {
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
  AI_PROVIDER_REQUESTS_PER_MINUTE,
} from './ai-planning.constants.js';
import { AiPlanningRateLimitService } from './ai-planning-rate-limit.service.js';

describe('AiPlanningRateLimitService', () => {
  it('uses the fixed conservative token reservation in the atomic Redis call', async () => {
    const reserveProviderRateLimit = vi.fn().mockResolvedValue({
      allowed: true,
      requests: 1,
      reservedInputTokens: AI_PROVIDER_INPUT_TOKEN_RESERVATION,
    });
    const service = new AiPlanningRateLimitService({
      reserveProviderRateLimit,
    } as never);

    await expect(service.reserve()).resolves.toMatchObject({ allowed: true });
    expect(reserveProviderRateLimit).toHaveBeenCalledWith(
      AI_PROVIDER_REQUESTS_PER_MINUTE,
      AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
      AI_PROVIDER_INPUT_TOKEN_RESERVATION,
    );
  });

  it('denies the eleventh concurrent reservation without exceeding either quota', async () => {
    let requests = 0;
    let tokens = 0;
    const reserveProviderRateLimit = vi.fn(
      async (requestLimit: number, tokenLimit: number, tokenBudget: number) => {
        await Promise.resolve();
        if (requests + 1 > requestLimit || tokens + tokenBudget > tokenLimit) {
          return { allowed: false, requests, reservedInputTokens: tokens };
        }
        requests += 1;
        tokens += tokenBudget;
        return { allowed: true, requests, reservedInputTokens: tokens };
      },
    );
    const service = new AiPlanningRateLimitService({
      reserveProviderRateLimit,
    } as never);

    const results = await Promise.all(
      Array.from({ length: 11 }, () => service.reserve()),
    );
    expect(results.filter(({ allowed }) => allowed)).toHaveLength(10);
    expect(results.filter(({ allowed }) => !allowed)).toHaveLength(1);
    expect(requests).toBe(10);
    expect(tokens).toBe(160_000);
  });
});
