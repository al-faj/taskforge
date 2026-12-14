import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { validateSync } from 'class-validator';
import { runtimeTuning } from '../config/runtime-tuning.js';
import { ForgotPasswordInput } from './dto/password-recovery.input.js';
import {
  PASSWORD_RECOVERY_QUEUE,
  type PasswordRecoveryJob,
} from './password-recovery-queue.service.js';
import { PasswordRecoveryService } from './password-recovery.service.js';

@Processor(PASSWORD_RECOVERY_QUEUE, {
  concurrency: 2,
  drainDelay: runtimeTuning.workerDrainDelaySeconds,
  stalledInterval: runtimeTuning.workerStalledIntervalMs,
  limiter: {
    max: 20,
    duration: 60_000,
  },
})
@Injectable()
export class PasswordRecoveryProcessor extends WorkerHost {
  private readonly logger = new Logger(
    PasswordRecoveryProcessor.name,
  );

  constructor(
    private readonly recovery: PasswordRecoveryService,
  ) {
    super();
  }

  async process(
    job: Job<PasswordRecoveryJob>,
  ): Promise<void> {
    if (job.name !== 'request-password-reset') return;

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
      // The raw reset token is generated only inside this worker.
      await this.recovery.deliver(email);
    } catch {
      this.logger.warn('Password recovery delivery failed');
      throw new Error('Password recovery delivery failed');
    }
  }
}
