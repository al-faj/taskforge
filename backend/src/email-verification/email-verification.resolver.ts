import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { ForgotPasswordInput } from '../auth/dto/password-recovery.input.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { EmailVerificationQueueService } from './email-verification-queue.service.js';
import { VerifyEmailInput } from './verify-email.input.js';

@Resolver()
export class EmailVerificationResolver {
  constructor(
    private readonly service: EmailVerificationService,
    private readonly queue: EmailVerificationQueueService,
    private readonly prisma: PrismaService,
  ) {}

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  requestEmailVerification(
    @Args('input') input: ForgotPasswordInput,
  ) {
    return this.queue.request(input.email);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  verifyEmail(
    @Args('input') input: VerifyEmailInput,
  ) {
    return this.service.verify(input.token, input.password);
  }

  @UseGuards(JwtAuthGuard)
  @Query(() => Boolean)
  async emailVerified(
    @CurrentUser() user: { id: string },
  ): Promise<boolean> {
    const account = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { emailVerifiedAt: true },
    });

    return Boolean(account?.emailVerifiedAt);
  }
}
