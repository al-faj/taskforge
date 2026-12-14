import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import { PrismaModule } from '../prisma/prisma.module.js';
import { QueuesModule } from '../queues/queues.module.js';

import {
  AI_ASSISTANT_INDEX_QUEUE,
  AiAssistantQueueService,
} from './ai-assistant-queue.service.js';

@Module({
  imports: [
    PrismaModule,
    QueuesModule,

    BullModule.registerQueue({
      name: AI_ASSISTANT_INDEX_QUEUE,
    }),
  ],

  providers: [AiAssistantQueueService],

  exports: [
    AiAssistantQueueService,
    BullModule,
  ],
})
export class AiAssistantQueueModule {}
