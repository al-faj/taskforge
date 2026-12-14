import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { QueuesModule } from '../queues/queues.module.js';
import { AI_PLANNER_QUEUE } from './ai-planning.constants.js';
import { AiPlanningProcessorService } from './ai-planning-processor.service.js';
import {
  AI_PLANNING_PROVIDER,
  DisabledAiPlanningProvider,
  MockAiPlanningProvider,
  N8nAiPlanningProvider,
  selectAiPlanningProvider,
} from './ai-planning-provider.js';
import { AiPlanningQueueService } from './ai-planning-queue.service.js';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';
import { AiPlanningRecoveryService } from './ai-planning-recovery.service.js';
import { AiPlanningProcessor } from './ai-planning.processor.js';
import { ConfigService } from '@nestjs/config';

@Module({
  imports: [
    PrismaModule,
    QueuesModule,
    BullModule.registerQueue({ name: AI_PLANNER_QUEUE }),
  ],
  providers: [
    AiPlanningQuotaService,
    DisabledAiPlanningProvider,
    MockAiPlanningProvider,
    N8nAiPlanningProvider,
    {
      provide: AI_PLANNING_PROVIDER,
      inject: [
        ConfigService,
        DisabledAiPlanningProvider,
        MockAiPlanningProvider,
        N8nAiPlanningProvider,
      ],
      useFactory: selectAiPlanningProvider,
    },
    AiPlanningQueueService,
    AiPlanningProcessorService,
    AiPlanningProcessor,
    AiPlanningRecoveryService,
  ],
  exports: [AiPlanningQueueService, AiPlanningRecoveryService],
})
export class AiPlanningWorkerModule {}
