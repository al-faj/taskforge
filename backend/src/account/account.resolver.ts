import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../users/entities/user.entity.js';
import { AccountService } from './account.service.js';
import {
  UpdateProfileInput,
  ChangePasswordInput,
  SignOutAllDevicesInput,
} from './dto/account.input.js';

@Resolver()
@UseGuards(JwtAuthGuard)
export class AccountResolver {
  constructor(
    private readonly accountService: AccountService,
  ) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Mutation(() => User)
  updateProfile(
    @CurrentUser() user: { id: string },
    @Args('input') input: UpdateProfileInput,
  ) {
    return this.accountService.updateProfile(
      user.id,
      input,
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  changePassword(
    @CurrentUser() user: { id: string },
    @Args('input') input: ChangePasswordInput,
  ) {
    return this.accountService.changePassword(
      user.id,
      input,
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Mutation(() => Boolean)
  signOutAllDevices(
    @CurrentUser() user: { id: string },
    @Args('input') input: SignOutAllDevicesInput,
  ) {
    return this.accountService.signOutAllDevices(
      user.id,
      input,
    );
  }
}
