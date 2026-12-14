import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AiPlanningVerificationController } from './ai-planning-verification.controller.js';
import { AiPlanningWebhookSecurityService } from './ai-planning-webhook-security.js';
import { AiPlanningDispatchService } from './ai-planning-dispatch.service.js';
import { AiPlanningRedisService } from './ai-planning-redis.service.js';
import { AiPlanningRateLimitService } from './ai-planning-rate-limit.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [AiPlanningVerificationController],
  providers: [AiPlanningWebhookSecurityService, AiPlanningDispatchService, AiPlanningRedisService, AiPlanningRateLimitService],
})
export class AiPlanningVerificationModule {}
