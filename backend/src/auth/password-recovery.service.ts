import { recoveryFrontendUrl } from './password-recovery-url.js';
import { validateSync } from 'class-validator';
import { ResetPasswordInput } from './dto/password-recovery.input.js';
import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import { hashPassword } from './password.util.js';

const TOKEN_TTL_MS = 15 * 60_000;
const RESEND_COOLDOWN_MS = 2 * 60_000;

const INVALID_TOKEN = 'Invalid or expired password reset token';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class PasswordRecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  private resetUrl(token: string): string {
    const url = recoveryFrontendUrl(this.config);

    url.pathname = '/reset-password';
    url.hash = 'token=' + token;

    return url.toString();
  }

  async deliver(email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const resetUrl = this.resetUrl(rawToken);

    const recipient = await this.prisma.$transaction(async tx => {
      const users = await tx.$queryRaw<{
        id: string;
        email: string;
      }[]>`
        SELECT id, email
        FROM "User"
        WHERE email = ${normalized}
        FOR UPDATE
      `;

      const user = users[0];

      if (!user) return null;

      const [clock] = await tx.$queryRaw<{ now: Date }[]>`
        SELECT clock_timestamp() AS now
      `;

      const now = clock.now;

      const previous = await tx.passwordResetToken.findUnique({
        where: { userId: user.id },
      });

      if (
        previous &&
        previous.expiresAt > now &&
        now.getTime() - previous.createdAt.getTime()
          < RESEND_COOLDOWN_MS
      ) {
        return null;
      }

      const data = {
        tokenHash,
        createdAt: now,
        expiresAt: new Date(now.getTime() + TOKEN_TTL_MS),
      };

      await tx.passwordResetToken.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          ...data,
        },
        update: data,
      });

      return user.email;
    });

    if (!recipient) return;

    try {
      await this.emailService.send({
        to: recipient,
        subject: 'Reset your TaskForge password',
        text: [
          'We received a request to reset your TaskForge password.',
          '',
          'Open this secure link to choose a new password:',
          resetUrl,
          '',
          'This link expires in 15 minutes and can only be used once.',
          '',
          'If you did not request a password reset, ignore this email.',
          'Your current password will remain unchanged.',
        ].join('\n'),
        idempotencyKey: 'password-reset-' + tokenHash,
      });
    } catch {
      // Never propagate provider errors containing sensitive data.
      throw new Error('Password recovery email delivery failed');
    }
  }

  async reset(rawToken: string, password: string): Promise<boolean> {
    if (
      typeof rawToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rawToken)
    ) {
      throw new BadRequestException(INVALID_TOKEN);
    }

    const input = Object.assign(
      new ResetPasswordInput(),
      { token: rawToken, password },
    );

    if (validateSync(input).length > 0) {
      throw new BadRequestException('Invalid new password');
    }

    const tokenHash = hashToken(rawToken);

    const candidate = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: {
        userId: true,
        expiresAt: true,
      },
    });

    if (!candidate || candidate.expiresAt <= new Date()) {
      throw new BadRequestException(INVALID_TOKEN);
    }

    // Expensive password hashing happens outside the transaction.
    const passwordHash = await hashPassword(password);

    return this.prisma.$transaction(async tx => {
      // Shared lock order for recovery and session issuance.
      const users = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "User"
        WHERE id = ${candidate.userId}
        FOR UPDATE
      `;

      if (!users.length) {
        throw new BadRequestException(INVALID_TOKEN);
      }

      const consumed = await tx.$executeRaw`
        DELETE FROM "PasswordResetToken"
        WHERE "userId" = ${candidate.userId}
          AND "tokenHash" = ${tokenHash}
          AND "expiresAt" > clock_timestamp()
      `;

      if (consumed !== 1) {
        throw new BadRequestException(INVALID_TOKEN);
      }

      await tx.user.update({
        where: { id: candidate.userId },
        data: {
          passwordHash,
          authVersion: { increment: 1 },
        },
      });

      await tx.refreshToken.deleteMany({
        where: { userId: candidate.userId },
      });

      return true;
    });
  }
}
