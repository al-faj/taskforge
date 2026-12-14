import { UseGuards } from '@nestjs/common';
import {
  Args,
  Query,
  Resolver,
} from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import {
  JwtAuthGuard,
} from '../auth/guards/jwt-auth.guard.js';
import {
  CurrentUser,
} from '../auth/decorators/current-user.decorator.js';
import { GlobalSearchInput } from './global-search.input.js';
import { GlobalSearchResult } from './global-search.entity.js';
import { GlobalSearchService } from './global-search.service.js';

@Resolver()
@UseGuards(JwtAuthGuard)
export class GlobalSearchResolver {
  constructor(
    private readonly service: GlobalSearchService,
  ) {}

  @Throttle({
    default: {
      limit: 30,
      ttl: 60_000,
    },
  })
  @Query(() => GlobalSearchResult)
  globalSearch(
    @CurrentUser() user: { id: string },
    @Args('input') input: GlobalSearchInput,
  ) {
    return this.service.search(user.id, input);
  }
}
