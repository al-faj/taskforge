import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { ProjectGeneralResolver } from './project-general.resolver.js';
import { ProjectGeneralService } from './project-general.service.js';
import { DiscussionAttachmentHttpModule } from './discussion-attachment-http.module.js';

@Module({
  imports: [PrismaModule, NotificationsModule, DiscussionAttachmentHttpModule],
  providers: [ProjectGeneralService, ProjectGeneralResolver],
})
export class ProjectGeneralModule {}
