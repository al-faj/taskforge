import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QueuesModule } from '../queues/queues.module.js';
import {
  EMAIL_VERIFICATION_QUEUE,
  EmailVerificationQueueService,
} from './email-verification-queue.service.js';

@Module({
  imports: [
    QueuesModule,
    BullModule.registerQueue({
      name: EMAIL_VERIFICATION_QUEUE,
    }),
  ],
  providers: [EmailVerificationQueueService],
  exports: [EmailVerificationQueueService],
})
export class EmailVerificationQueueModule {}
