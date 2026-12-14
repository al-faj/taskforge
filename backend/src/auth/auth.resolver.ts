import { EmailVerificationQueueService } from '../email-verification/email-verification-queue.service.js';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Logger, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { AuthService } from './auth.service.js';
import { RegisterInput } from './dto/register.input.js';
import { RegisterWithInvitationInput } from './dto/register-with-invitation.input.js';
import { LoginInput } from './dto/login.input.js';
import { RefreshTokenInput } from './dto/refresh-token.input.js';
import { User } from '../users/entities/user.entity.js';
import { AuthPayload } from './entities/auth-payload.entity.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { Roles } from './decorators/roles.decorator.js';

@Resolver()
export class AuthResolver {
  private readonly logger = new Logger(AuthResolver.name);

  constructor(
    private authService: AuthService,
    private readonly verificationQueue: EmailVerificationQueueService,
  ) {}

  private async requestVerification(email: string): Promise<void> {
    try {
      await this.verificationQueue.request(email);
    } catch {
      this.logger.warn('Initial email verification request failed');
    }
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => User)
  async register(@Args('input') input: RegisterInput) {
    const user = await this.authService.register(input);

    await this.requestVerification(user.email);

    return user;
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => User)
  async registerWithInvitation(
    @Args('input') input: RegisterWithInvitationInput,
  ) {
    const user = await this.authService.registerWithInvitation(input);

    await this.requestVerification(user.email);

    return user;
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => AuthPayload)
  login(@Args('input') input: LoginInput) {
    return this.authService.login(input);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => AuthPayload)
  refresh(@Args('input') input: RefreshTokenInput) {
    return this.authService.refresh(input.refreshToken);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  logout(@Args('input') input: RefreshTokenInput) {
    return this.authService.logout(input.refreshToken);
  }

  @Query(() => User)
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: { id: string }) {
    return this.authService.me(user.id);
  }

  @Query(() => String)
  @Roles(Role.ADMIN)
  @UseGuards(JwtAuthGuard, RolesGuard)
  adminOnly() {
    return 'You are an ADMIN of this organization';
  }
}
