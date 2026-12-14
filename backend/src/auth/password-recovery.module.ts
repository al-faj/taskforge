import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from '../prisma/prisma.module.js';
import { QueuesModule } from '../queues/queues.module.js';
import { EmailModule } from '../email/email.module.js';
import {
  PASSWORD_RECOVERY_QUEUE,
  PasswordRecoveryQueueService,
} from './password-recovery-queue.service.js';
import { PasswordRecoveryService } from './password-recovery.service.js';
import { PasswordRecoveryResolver } from './password-recovery.resolver.js';

@Module({
  imports: [
    PrismaModule,
    QueuesModule,
    EmailModule,
    BullModule.registerQueue({
      name: PASSWORD_RECOVERY_QUEUE,
    }),
  ],
  providers: [
    PasswordRecoveryService,
    PasswordRecoveryQueueService,
    PasswordRecoveryResolver,
  ],
})
export class PasswordRecoveryModule {}
