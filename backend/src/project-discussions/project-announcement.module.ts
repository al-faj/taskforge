import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProjectAnnouncementResolver } from './project-announcement.resolver.js';
import { ProjectAnnouncementService } from './project-announcement.service.js';

@Module({
  imports: [PrismaModule, NotificationsModule],
  providers: [ProjectAnnouncementService, ProjectAnnouncementResolver],
})
export class ProjectAnnouncementModule {}
