import { recoveryFrontendUrl } from '../auth/password-recovery-url.js';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { validateSync } from 'class-validator';
import { ForgotPasswordInput } from '../auth/dto/password-recovery.input.js';

export const EMAIL_VERIFICATION_QUEUE = 'email-verification';

export type EmailVerificationJob = {
  email: string;
  requestedAt: number;
};

@Injectable()
export class EmailVerificationQueueService {
  constructor(
    @InjectQueue(EMAIL_VERIFICATION_QUEUE)
    private readonly queue: Queue<EmailVerificationJob>,
    private readonly config: ConfigService,
  ) {}

  async request(email: string): Promise<boolean> {
    if (typeof email !== 'string') {
      throw new BadRequestException('Invalid email address');
    }

    const normalized = email.trim().toLowerCase();

    const input = Object.assign(
      new ForgotPasswordInput(),
      { email: normalized },
    );

    if (validateSync(input).length > 0) {
      throw new BadRequestException('Invalid email address');
    }

    try {
      // Fail safely if verification links cannot be configured.
      recoveryFrontendUrl(this.config);

      const secret = this.config.getOrThrow<string>(
        'JWT_ACCESS_SECRET',
      );

      const key = createHmac('sha256', secret)
        .update('email-verification-v1\0')
        .update(normalized)
        .digest('hex');

      await this.queue.add(
        'request-email-verification',
        {
          email: normalized,
          requestedAt: Date.now(),
        },
        {
          jobId: randomUUID(),
          deduplication: {
            id: key,
            ttl: 120_000,
          },
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );

      return true;
    } catch {
      throw new Error(
        'Email verification is temporarily unavailable',
      );
    }
  }
}
