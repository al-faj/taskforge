import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { validateSync } from 'class-validator';
import { runtimeTuning } from '../config/runtime-tuning.js';
import { ForgotPasswordInput } from '../auth/dto/password-recovery.input.js';
import {
  EMAIL_VERIFICATION_QUEUE,
  type EmailVerificationJob,
} from './email-verification-queue.service.js';
import { EmailVerificationService } from './email-verification.service.js';

@Processor(EMAIL_VERIFICATION_QUEUE, {
  concurrency: 2,
  drainDelay: runtimeTuning.workerDrainDelaySeconds,
  stalledInterval: runtimeTuning.workerStalledIntervalMs,
  limiter: {
    max: 20,
    duration: 60_000,
  },
})
@Injectable()
export class EmailVerificationProcessor extends WorkerHost {
  private readonly logger = new Logger(
    EmailVerificationProcessor.name,
  );

  constructor(
    private readonly recovery: EmailVerificationService,
  ) {
    super();
  }

  async process(
    job: Job<EmailVerificationJob>,
  ): Promise<void> {
    if (job.name !== 'request-email-verification') return;

    const { email, requestedAt } = job.data;

    const age = Date.now() - requestedAt;

    if (
      !Number.isFinite(requestedAt) ||
      age < 0 ||
      age > 5 * 60_000
    ) {
      return;
    }

    const input = Object.assign(
      new ForgotPasswordInput(),
      { email },
    );

    if (validateSync(input).length > 0) return;

    try {
      // The raw verification token is generated only inside this worker.
      await this.recovery.deliver(email);
    } catch {
      this.logger.warn('Email verification delivery failed');
      throw new Error('Email verification delivery failed');
    }
  }
}
