import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { startupFailureDiagnostic } from '../common/startup-failure.js';
import { withStartupTimeout } from '../common/startup-timeout.js';
import { createRedisConfig } from '../config/redis.config.js';

const REDIS_STARTUP_TIMEOUT_MS = 5_000;
const RATE_LIMIT_LUA = `
local now = redis.call('TIME')
local nowMs = (tonumber(now[1]) * 1000) + math.floor(tonumber(now[2]) / 1000)
local key = KEYS[1]
local requestLimit = tonumber(ARGV[1])
local tokenLimit = tonumber(ARGV[2])
local tokenBudget = tonumber(ARGV[3])
local reservationId = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', nowMs - 60000)

local entries = redis.call('ZRANGE', key, 0, -1)
local requests = #entries
local tokens = 0

for _, entry in ipairs(entries) do
  local budget = tonumber(string.match(entry, ':(%d+)$'))
  if not budget then
    return redis.error_reply('Invalid rate limit state')
  end
  tokens = tokens + budget
end

if requests + 1 > requestLimit or tokens + tokenBudget > tokenLimit then
  return {0, requests, tokens}
end

local member = reservationId .. ':' .. tokenBudget

if redis.call('ZADD', key, 'NX', nowMs, member) ~= 1 then
  return redis.error_reply('Duplicate reservation')
end

redis.call('PEXPIRE', key, 65000)

return {1, requests + 1, tokens + tokenBudget}
`;

export type ProviderRateLimitResult = {
  allowed: boolean;
  requests: number;
  reservedInputTokens: number;
};

@Injectable()
export class AiPlanningRedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiPlanningRedisService.name);
  private readonly redis: Redis;
  private readonly enabled: boolean;

  constructor(config: ConfigService) {
    this.enabled = config.get<string>('AI_PLANNER_PROVIDER') === 'n8n';
    this.redis = new Redis({
      ...createRedisConfig(config),
      lazyConnect: true,
      connectTimeout: 1_000,
      commandTimeout: 1_000,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: (times: number) => Math.min(times * 500, 2_000),
    });
    this.redis.on('error', (error: Error) => {
      this.logger.warn({
        event: 'redis.ai_planner_security.connection_error',
        message: 'AI planner security Redis connection error',
        ...startupFailureDiagnostic(error),
      });
    });
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) return;
    try {
      await withStartupTimeout(
        'AI planner security Redis connection',
        this.redis.connect(),
        REDIS_STARTUP_TIMEOUT_MS,
      );
    } catch (error) {
      this.logger.warn({
        event: 'redis.ai_planner_security.startup_unavailable',
        message:
          'AI planner security Redis unavailable; verification and dispatch fail closed',
        ...startupFailureDiagnostic(error),
      });
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  private assertReady(): void {
    if (!this.enabled || this.redis.status !== 'ready') {
      throw new Error('AI planner security Redis is unavailable');
    }
  }

  async consumeNonce(nonce: string, ttlMs: number): Promise<boolean> {
    this.assertReady();
    return (
      (await this.redis.set(
        `taskforge:ai:n8n:nonce:v1:${nonce}`,
        '1',
        'PX',
        ttlMs,
        'NX',
      )) === 'OK'
    );
  }

  async reserveProviderRateLimit(
    requestLimit: number,
    inputTokenLimit: number,
    inputTokenBudget: number,
  ): Promise<ProviderRateLimitResult> {
    this.assertReady();
    const result = await this.redis.eval(
      RATE_LIMIT_LUA,
      1,
      'taskforge:ai:n8n:rate:v2:rolling',
      requestLimit,
      inputTokenLimit,
      inputTokenBudget,
      randomBytes(16).toString('hex'),
    );
    if (
      !Array.isArray(result) ||
      result.length !== 3 ||
      !result.every((entry) => typeof entry === 'number')
    ) {
      throw new Error('Invalid AI provider rate limit response');
    }
    return {
      allowed: result[0] === 1,
      requests: result[1],
      reservedInputTokens: result[2],
    };
  }
}
