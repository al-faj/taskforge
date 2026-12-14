import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { DiscussionAttachmentController } from './discussion-attachment.controller.js';
import { DiscussionAttachmentHttpRuntime } from './discussion-attachment-http.runtime.js';

@Module({ imports: [AuthModule, PrismaModule], controllers: [DiscussionAttachmentController], providers: [DiscussionAttachmentHttpRuntime] })
export class DiscussionAttachmentHttpModule {}
