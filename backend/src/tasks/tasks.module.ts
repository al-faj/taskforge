import { ProjectTimelineService } from './project-timeline.service.js';
import { ProjectTimelineResolver } from './project-timeline.resolver.js';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { QueuesModule } from '../queues/queues.module.js';
import { TasksResolver } from './tasks.resolver.js';
import { TasksService } from './tasks.service.js';
import { TaskDependenciesService } from './task-dependencies.service.js';
import { TaskDependenciesResolver } from './task-dependencies.resolver.js';

@Module({
  imports: [PrismaModule, NotificationsModule, QueuesModule],
  providers: [TasksService, TasksResolver, TaskDependenciesService, TaskDependenciesResolver, ProjectTimelineService, ProjectTimelineResolver],
  exports: [TasksService, TaskDependenciesService],
})
export class TasksModule {}
