import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import { recoveryFrontendUrl } from '../auth/password-recovery-url.js';
import { verifyPassword } from '../auth/password.util.js';
import { unicodeCodePointLength } from '../common/validation/input-validation.js';

const TOKEN_TTL_MS = 30 * 60_000;
const RESEND_COOLDOWN_MS = 2 * 60_000;

const INVALID_TOKEN = 'Invalid or expired email verification token';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class EmailVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  async deliver(email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);

    const url = recoveryFrontendUrl(this.config);
    url.pathname = '/verify-email';
    url.hash = 'token=' + rawToken;

    const recipient = await this.prisma.$transaction(async tx => {
      const users = await tx.$queryRaw<{
        id: string;
        email: string;
        emailVerifiedAt: Date | null;
      }[]>`
        SELECT id, email, "emailVerifiedAt"
        FROM "User"
        WHERE email = ${normalized}
        FOR UPDATE
      `;

      const user = users[0];

      if (!user || user.emailVerifiedAt) return null;

      const [clock] = await tx.$queryRaw<{ now: Date }[]>`
        SELECT clock_timestamp() AS now
      `;

      const now = clock.now;

      const previous = await tx.emailVerificationToken.findUnique({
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

      await tx.emailVerificationToken.upsert({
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
        subject: 'Verify your TaskForge email address',
        text: [
          'Confirm your email address to verify your TaskForge account.',
          '',
          'Open this secure link:',
          url.toString(),
          '',
          'Enter your account password on the TaskForge verification page.',
          'This link expires in 30 minutes and can only be used once.',
          '',
          'If you did not create this account or request verification,',
          'ignore this email. Never share your password or verification link.',
        ].join('\n'),
        idempotencyKey: 'email-verification-' + tokenHash,
      });
    } catch {
      throw new Error('Email verification delivery failed');
    }
  }

  async verify(
    rawToken: string,
    password: string,
  ): Promise<boolean> {
    if (
      typeof rawToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rawToken)
    ) {
      throw new BadRequestException(INVALID_TOKEN);
    }

    if (
      typeof password !== 'string' ||
      password.length === 0 ||
      unicodeCodePointLength(password) > 72
    ) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const tokenHash = hashToken(rawToken);

    const candidate = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      select: {
        userId: true,
        expiresAt: true,
        user: {
          select: {
            passwordHash: true,
            authVersion: true,
            emailVerifiedAt: true,
          },
        },
      },
    });

    if (
      !candidate ||
      candidate.expiresAt <= new Date() ||
      candidate.user.emailVerifiedAt
    ) {
      throw new BadRequestException(INVALID_TOKEN);
    }

    if (!await verifyPassword(
      password,
      candidate.user.passwordHash,
    )) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.prisma.$transaction(async tx => {
      // Follow the existing user-first lock order.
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
        DELETE FROM "EmailVerificationToken"
        WHERE "userId" = ${candidate.userId}
          AND "tokenHash" = ${tokenHash}
          AND "expiresAt" > clock_timestamp()
      `;

      if (consumed !== 1) {
        throw new BadRequestException(INVALID_TOKEN);
      }

      const updated = await tx.user.updateMany({
        where: {
          id: candidate.userId,
          emailVerifiedAt: null,
          passwordHash: candidate.user.passwordHash,
          authVersion: candidate.user.authVersion,
        },
        data: {
          emailVerifiedAt: new Date(),
        },
      });

      if (updated.count !== 1) {
        throw new BadRequestException(INVALID_TOKEN);
      }

      return true;
    });
  }
}
