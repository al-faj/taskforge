import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { EmailModule } from '../email/email.module.js';
import { EmailVerificationQueueModule } from './email-verification-queue.module.js';
import { EmailVerificationService } from './email-verification.service.js';
import { EmailVerificationProcessor } from './email-verification.processor.js';

@Module({
  imports: [
    PrismaModule,
    EmailModule,
    EmailVerificationQueueModule,
  ],
  providers: [
    EmailVerificationService,
    EmailVerificationProcessor,
  ],
})
export class EmailVerificationWorkerModule {}
