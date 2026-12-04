import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { AiPlanningResolver } from './ai-planning.resolver.js';
import { AiPlanningJobsService } from './ai-planning-jobs.service.js';
import { AiPlanningQuotaService } from './ai-planning-quota.service.js';
import { AiPlanningService } from './ai-planning.service.js';

@Module({
  imports: [PrismaModule, TasksModule],
  providers: [
    AiPlanningService,
    AiPlanningJobsService,
    AiPlanningQuotaService,
    AiPlanningResolver,
  ],
  exports: [AiPlanningQuotaService],
})
export class AiPlanningModule {}
