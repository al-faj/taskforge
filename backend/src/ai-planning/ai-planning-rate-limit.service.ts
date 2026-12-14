import { Injectable } from '@nestjs/common';
import {
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
  AI_PROVIDER_REQUESTS_PER_MINUTE,
} from './ai-planning.constants.js';
import { AiPlanningRedisService } from './ai-planning-redis.service.js';

@Injectable()
export class AiPlanningRateLimitService {
  constructor(private readonly redis: AiPlanningRedisService) {}

  reserve() {
    return this.redis.reserveProviderRateLimit(
      AI_PROVIDER_REQUESTS_PER_MINUTE,
      AI_PROVIDER_INPUT_TOKENS_PER_MINUTE,
      AI_PROVIDER_INPUT_TOKEN_RESERVATION,
    );
  }
}
