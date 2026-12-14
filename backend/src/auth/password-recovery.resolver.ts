import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import {
  ForgotPasswordInput,
  ResetPasswordInput,
} from './dto/password-recovery.input.js';
import { PasswordRecoveryQueueService } from './password-recovery-queue.service.js';
import { PasswordRecoveryService } from './password-recovery.service.js';

@Resolver()
export class PasswordRecoveryResolver {
  constructor(
    private readonly recovery: PasswordRecoveryService,
    private readonly queue: PasswordRecoveryQueueService,
  ) {}

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  forgotPassword(
    @Args('input') input: ForgotPasswordInput,
  ) {
    return this.queue.request(input.email);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  resetPassword(
    @Args('input') input: ResetPasswordInput,
  ) {
    return this.recovery.reset(
      input.token,
      input.password,
    );
  }
}
