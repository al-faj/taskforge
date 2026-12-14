import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module.js';

import {
  AiAssistantQueueModule,
} from './ai-assistant-queue.module.js';

import {
  GeminiEmbeddingProvider,
} from './ai-assistant-gemini.js';

import {
  ASSISTANT_EMBEDDING_PROVIDER,
  AiAssistantIndexProcessor,
} from './ai-assistant-index.processor.js';

@Module({
  imports: [
    PrismaModule,
    AiAssistantQueueModule,
  ],

  providers: [
    {
      provide: ASSISTANT_EMBEDDING_PROVIDER,

      useFactory: () => {
        if (
          process.env.NODE_ENV === 'production' &&
          process.env.AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED !== 'true'
        ) {
          throw new Error(
            'AI assistant external processing is not approved',
          );
        }

        return new GeminiEmbeddingProvider(
          process.env.AI_ASSISTANT_GEMINI_API_KEY ?? '',
        );
      },
    },

    AiAssistantIndexProcessor,
  ],
})
export class AiAssistantWorkerModule {}
