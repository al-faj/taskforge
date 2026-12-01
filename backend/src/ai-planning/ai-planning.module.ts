import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { AiPlanningResolver } from './ai-planning.resolver.js';
import { AiPlanningService } from './ai-planning.service.js';

@Module({
  imports: [PrismaModule, TasksModule],
  providers: [AiPlanningService, AiPlanningResolver],
})
export class AiPlanningModule {}
