import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';

import { AiAssistantQueueModule } from './ai-assistant-queue.module.js';
import { AiAssistantService } from './ai-assistant.service.js';
import { AiAssistantResolver } from './ai-assistant.resolver.js';
import { ForgeConversationService } from './forge-conversation.service.js';
import { ForgeConversationResolver } from './forge-conversation.resolver.js';

@Module({
  imports: [
    AuthModule,
    PrismaModule,
    AiAssistantQueueModule,
  ],
  providers: [
    AiAssistantService,
    AiAssistantResolver,
    ForgeConversationService,
    ForgeConversationResolver,
  ],
})
export class AiAssistantModule {}
