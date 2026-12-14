import { PrismaService } from '../prisma/prisma.service.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Module, UseGuards } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { Context, GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { InvitationThrottlerGuard } from './invitation-throttler.guard.js';

@Resolver()
class InvitationThrottleProbeResolver {
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  @Query(() => String)
  @UseGuards(JwtAuthGuard, InvitationThrottlerGuard)
  invitationThrottleProbe(
    @Context() context: { req: { user: { id: string } } },
  ): string {
    return context.req.user.id;
  }
}

@Module({
  imports: [
    JwtModule.register({ secret: 't'.repeat(32) }),
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 60_000, limit: 100 },
    ]),
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      context: ({ req }: { req: unknown }) => ({ req }),
    }),
  ],
  providers: [
      {
        provide: PrismaService,
        useValue: {
          user: {
            findUnique: async () => ({
              authVersion: 0,
            }),
          },
        },
      },

    InvitationThrottleProbeResolver,
    JwtAuthGuard,
    InvitationThrottlerGuard,
  ],
})
class InvitationThrottleProbeModule {}

describe('InvitationThrottlerGuard', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let url: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [InvitationThrottleProbeModule],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set('trust proxy', true);
    jwt = app.get(JwtService);
    await app.listen(0);
    url = `${(await app.getUrl()).replace('[::1]', 'localhost')}/graphql`;
  });

  afterAll(async () => {
    await app?.close();
  });

  async function token(userId: string): Promise<string> {
    return jwt.signAsync(
      { sub: userId, nonce: randomUUID() },
      { algorithm: 'HS256' },
    );
  }

  async function request(accessToken: string, clientIp: string) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        'x-forwarded-for': clientIp,
      },
      body: JSON.stringify({ query: '{ invitationThrottleProbe }' }),
    });

    return (await response.json()) as {
      data?: { invitationThrottleProbe?: string };
      errors?: Array<{ extensions?: { code?: string } }>;
    };
  }

  it('keeps refreshed tokens and different IPs in one user bucket', async () => {
    const firstToken = await token('user-1');
    const refreshedToken = await token('user-1');

    expect(
      (await request(firstToken, '198.51.100.10')).data
        ?.invitationThrottleProbe,
    ).toBe('user-1');
    expect(
      (await request(refreshedToken, '203.0.113.20')).data
        ?.invitationThrottleProbe,
    ).toBe('user-1');
    expect(
      (await request(refreshedToken, '192.0.2.30')).errors?.[0]?.extensions
        ?.code,
    ).toBe('TOO_MANY_REQUESTS');
  });

  it('limits different authenticated users independently', async () => {
    const otherUserToken = await token('user-2');

    expect(
      (await request(otherUserToken, '198.51.100.10')).data
        ?.invitationThrottleProbe,
    ).toBe('user-2');
    expect(
      (await request(otherUserToken, '203.0.113.20')).data
        ?.invitationThrottleProbe,
    ).toBe('user-2');
  });
});
