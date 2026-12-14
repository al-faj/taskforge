
import { Test } from '@nestjs/testing';
import { UseGuards } from '@nestjs/common';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { Queue, Worker } from 'bullmq';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { GqlThrottlerGuard } from '../common/guards/gql-throttler.guard.js';
import { SafeValidationPipe } from '../common/graphql/safe-validation.js';
import { formatGraphQLError } from '../common/graphql/format-error.js';
import { PasswordRecoveryResolver } from './password-recovery.resolver.js';
import { PasswordRecoveryProcessor } from './password-recovery.processor.js';
import {
  PasswordRecoveryQueueService,
  type PasswordRecoveryJob,
} from './password-recovery-queue.service.js';

@Resolver()
class RecoverySessionProbe {
  @Query(() => Boolean)
  @UseGuards(JwtAuthGuard)
  recoverySessionProbe() {
    return true;
  }
}


import { JwtService } from '@nestjs/jwt';
import { TokenService } from './token.service.js';

import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import { PasswordRecoveryService } from './password-recovery.service.js';
import { verifyPassword } from './password.util.js';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!url)('Password recovery PostgreSQL integration', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const db = new URL(url!);

    if (
      db.protocol !== 'postgresql:' ||
      db.hostname !== '127.0.0.1' ||
      db.username !== 'rag_qa' ||
      db.pathname !== '/taskforge_rag_qa' ||
      !db.port ||
      process.env.DATABASE_URL !== url
    ) {
      throw new Error('Unsafe integration database');
    }

    prisma = new PrismaClient({ datasourceUrl: url });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  function token() {
    const raw = randomBytes(32).toString('hex');

    return {
      raw,
      hash: createHash('sha256').update(raw).digest('hex'),
    };
  }

  async function user() {
    return prisma.user.create({
      data: {
        name: 'Synthetic Recovery User',
        email: randomUUID() + '@example.invalid',
        passwordHash: 'synthetic-only',
      },
    });
  }

  async function issue(userId: string, tokenHash = token().hash) {
    const createdAt = new Date();

    return prisma.passwordResetToken.create({
      data: {
        userId,
        tokenHash,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 15 * 60_000),
      },
    });
  }


  describe('Password recovery service', () => {
    function setup() {
      const send = vi.fn(async (_input: {
        to: string;
        subject: string;
        text: string;
      }) => undefined);

      const api = new PasswordRecoveryService(
        prisma as unknown as PrismaService,
        new ConfigService({
          FRONTEND_URL: 'https://taskforge.example.invalid',
          NODE_ENV: 'test',
        }),
        { send } as unknown as EmailService,
      );

      function rawToken() {
        const text = send.mock.calls[0][0].text;
        const match = text.match(/#token=([a-f0-9]{64})/);

        if (!match) throw new Error('Missing synthetic reset token');

        return match[1];
      }

      return { api, send, rawToken };
    }


    function sessions() {
      const jwt = new JwtService({
        secret: 'synthetic-recovery-integration-secret-only',
        signOptions: {
          algorithm: 'HS256',
          expiresIn: '15m',
        },
      });

      return {
        jwt,
        tokens: new TokenService(
          jwt,
          new ConfigService({ REFRESH_TOKEN_TTL_DAYS: 7 }),
          prisma as unknown as PrismaService,
        ),
      };
    }

    it('includes the verified authentication version in signed JWTs', async () => {
      const account = await user();
      const { jwt, tokens } = sessions();

      const signed = await tokens.signAccessToken(
        account.id,
        account.authVersion,
      );

      const payload = await jwt.verifyAsync(signed);

      expect(payload.sub).toBe(account.id);
      expect(payload.av).toBe(account.authVersion);
    });

    it('rejects refresh issuance using a stale authentication version', async () => {
      const account = await user();
      const { api, rawToken } = setup();
      const { tokens } = sessions();

      await api.deliver(account.email);
      await api.reset(rawToken(), 'SyntheticPassword123!');

      await expect(tokens.issueRefreshToken(
        account.id,
        account.authVersion,
      )).rejects.toThrow('Invalid email or password');

      expect(await prisma.refreshToken.count({
        where: { userId: account.id },
      })).toBe(0);

      const freshToken = await tokens.issueRefreshToken(
        account.id,
        account.authVersion + 1,
      );

      expect(await tokens.getRefreshTokenUserId(freshToken))
        .toBe(account.id);
    });

    it('does not leave a valid refresh session after concurrent issuance and reset', async () => {
      const account = await user();
      const { api, rawToken } = setup();
      const { tokens } = sessions();

      await api.deliver(account.email);

      const [issued, reset] = await Promise.allSettled([
        tokens.issueRefreshToken(
          account.id,
          account.authVersion,
        ),
        api.reset(rawToken(), 'SyntheticPassword123!'),
      ]);

      expect(reset.status).toBe('fulfilled');

      if (issued.status === 'fulfilled') {
        expect(await tokens.getRefreshTokenUserId(issued.value))
          .toBeNull();
      } else {
        expect(issued.reason).toMatchObject({
          message: 'Invalid email or password',
        });
      }

      expect(await prisma.refreshToken.count({
        where: { userId: account.id },
      })).toBe(0);
    });

    it('does not preserve a rotated session after concurrent password reset', async () => {
      const account = await user();
      const { api, rawToken } = setup();
      const { tokens } = sessions();

      const original = await tokens.issueRefreshToken(
        account.id,
        account.authVersion,
      );

      await api.deliver(account.email);

      const [rotated, reset] = await Promise.all([
        tokens.rotateRefreshToken(original, account.authVersion),
        api.reset(rawToken(), 'SyntheticPassword123!'),
      ]);

      expect(reset).toBe(true);

      expect(await tokens.getRefreshTokenUserId(original))
        .toBeNull();

      if (rotated) {
        expect(await tokens.getRefreshTokenUserId(
          rotated.refreshToken,
        )).toBeNull();
      }

      expect(await prisma.refreshToken.count({
        where: { userId: account.id },
      })).toBe(0);
    });

    it('allows exactly one rotation when two requests use the same refresh token', async () => {
      const account = await user();
      const { tokens } = sessions();

      const original = await tokens.issueRefreshToken(
        account.id,
        account.authVersion,
      );

      const results = await Promise.all([
        tokens.rotateRefreshToken(original, account.authVersion),
        tokens.rotateRefreshToken(original, account.authVersion),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);

      expect(await prisma.refreshToken.count({
        where: { userId: account.id },
      })).toBe(1);
    });


    it('verifies complete password recovery through GraphQL HTTP', async () => {
      const account = await user();
      const { api, send, rawToken } = setup();

      const port = process.env.TASKFORGE_RAG_QA_REDIS_PORT;
      const password = process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;

      if (!port || !password) {
        throw new Error('Isolated Redis configuration required');
      }

      const connection = {
        host: '127.0.0.1',
        port: Number(port),
        password,
        maxRetriesPerRequest: null,
      };

      const name = 'recovery-http-qa-' + randomUUID();

      const queue = new Queue<PasswordRecoveryJob>(
        name, { connection },
      );

      const processor = new PasswordRecoveryProcessor(api);

      const worker = new Worker<PasswordRecoveryJob>(
        name,
        job => processor.process(job),
        { connection },
      );

      const config = new ConfigService({
        JWT_ACCESS_SECRET: randomUUID() + randomUUID(),
        FRONTEND_URL: 'https://taskforge.example.invalid',
        NODE_ENV: 'test',
      });

      const queueService = new PasswordRecoveryQueueService(
        queue, config,
      );

      try {
        await worker.waitUntilReady();

        const module = await Test.createTestingModule({
          imports: [
            JwtModule.register({
              secret: randomUUID() + randomUUID(),
              signOptions: {
                algorithm: 'HS256',
                expiresIn: '15m',
              },
            }),
            ThrottlerModule.forRoot([
              { ttl: 60_000, limit: 100 },
            ]),
            GraphQLModule.forRoot<ApolloDriverConfig>({
              driver: ApolloDriver,
              autoSchemaFile: true,
              context: ({ req }) => ({ req }),
              formatError: (formatted, error) =>
                formatGraphQLError(formatted, error),
            }),
          ],
          providers: [
            PasswordRecoveryResolver,
            RecoverySessionProbe,
            JwtAuthGuard,
            { provide: APP_GUARD, useClass: GqlThrottlerGuard },
            { provide: PrismaService, useValue: prisma },
            { provide: PasswordRecoveryService, useValue: api },
            {
              provide: PasswordRecoveryQueueService,
              useValue: queueService,
            },
          ],
        }).compile();

        const app = module.createNestApplication();

        app.useGlobalPipes(new SafeValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }));

        try {
          await app.listen(0, '127.0.0.1');

          const endpoint = (await app.getUrl()) + '/graphql';
          const jwt = module.get(JwtService);

          const tokens = new TokenService(
            jwt,
            config,
            prisma as unknown as PrismaService,
          );

          const oldAccess = await tokens.signAccessToken(
            account.id, 0,
          );

          const legacyAccess = await jwt.signAsync({
            sub: account.id,
          });

          const oldRefresh = await tokens.issueRefreshToken(
            account.id, 0,
          );

          async function request(
            query: string,
            input?: object,
            accessToken?: string,
          ) {
            const response = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...(accessToken ? {
                  authorization: 'Bearer ' + accessToken,
                } : {}),
              },
              body: JSON.stringify({
                query,
                variables: input ? { input } : {},
              }),
            });

            return response.json();
          }

          const forgot = `
            mutation Forgot($input: ForgotPasswordInput!) {
              forgotPassword(input: $input)
            }
          `;

          const reset = `
            mutation Reset($input: ResetPasswordInput!) {
              resetPassword(input: $input)
            }
          `;

          const probe = '{ recoverySessionProbe }';

          expect(await request(probe, undefined, oldAccess))
            .toMatchObject({
              data: { recoverySessionProbe: true },
            });

          const known = await request(forgot, {
            email: account.email,
          });

          const unknown = await request(forgot, {
            email: randomUUID() + '@example.invalid',
          });

          expect(known).toEqual(unknown);
          expect(known).toEqual({
            data: { forgotPassword: true },
          });

          await vi.waitFor(() => {
            expect(send).toHaveBeenCalledTimes(1);
          }, { timeout: 5000 });

          const raw = rawToken();

          expect(JSON.stringify(known)).not.toContain(raw);

          const changed = await request(reset, {
            token: raw,
            password: 'SyntheticPassword123!',
          });

          expect(changed).toEqual({
            data: { resetPassword: true },
          });

          expect((await request(
            probe, undefined, oldAccess,
          )).errors).toBeDefined();

          expect((await request(
            probe, undefined, legacyAccess,
          )).errors).toBeDefined();

          expect(await tokens.getRefreshTokenUserId(oldRefresh))
            .toBeNull();

          const currentAccess = await tokens.signAccessToken(
            account.id, 1,
          );

          expect(await request(
            probe, undefined, currentAccess,
          )).toMatchObject({
            data: { recoverySessionProbe: true },
          });

          const replay = await request(reset, {
            token: raw,
            password: 'AnotherSyntheticPassword123!',
          });

          expect(replay.errors).toBeDefined();

          expect(JSON.stringify(replay)).not.toContain(raw);

          expect(replay.errors[0].message)
            .toBe('Invalid or expired password reset token');

          // First two recovery requests have already been made.
          for (let i = 0; i < 3; i++) {
            expect((await request(forgot, {
              email: randomUUID() + '@example.invalid',
            })).data?.forgotPassword).toBe(true);
          }

          const throttled = await request(forgot, {
            email: randomUUID() + '@example.invalid',
          });

          expect(throttled.errors).toBeDefined();

          expect(throttled.errors[0].extensions.code)
            .toBe('TOO_MANY_REQUESTS');

        } finally {
          await app.close();
        }
      } finally {
        await worker.close();
        await queue.close();
      }
    }, 30000);

    it('generates a real reset email without storing the raw token', async () => {
      const account = await user();
      const { api, send, rawToken } = setup();

      await api.deliver(account.email);

      expect(send).toHaveBeenCalledTimes(1);

      expect(send.mock.calls[0][0].to).toBe(account.email);

      const raw = rawToken();

      const stored = await prisma.passwordResetToken.findUniqueOrThrow({
        where: { userId: account.id },
      });

      expect(stored.tokenHash).toBe(
        createHash('sha256').update(raw).digest('hex'),
      );

      expect(stored.tokenHash).not.toBe(raw);

      expect(
        stored.expiresAt.getTime() - stored.createdAt.getTime(),
      ).toBe(15 * 60_000);
    });

    it('does not send recovery emails for unknown users', async () => {
      const { api, send } = setup();

      await api.deliver(randomUUID() + '@example.invalid');

      expect(send).not.toHaveBeenCalled();
    });

    it('prevents repeated email delivery within the cooldown', async () => {
      const account = await user();
      const { api, send } = setup();

      await Promise.all([
        api.deliver(account.email),
        api.deliver(account.email.toUpperCase()),
      ]);

      expect(send).toHaveBeenCalledTimes(1);
    });

    it('resets a password and revokes existing refresh sessions', async () => {
      const account = await user();
      const { api, rawToken } = setup();

      await prisma.refreshToken.create({
        data: {
          userId: account.id,
          tokenHash: token().hash,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      await api.deliver(account.email);

      const raw = rawToken();

      expect(await api.reset(raw, 'SyntheticPassword123!'))
        .toBe(true);

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: account.id },
      });

      expect(stored.authVersion).toBe(1);

      expect(await verifyPassword(
        'SyntheticPassword123!',
        stored.passwordHash,
      )).toBe(true);

      expect(await prisma.refreshToken.count({
        where: { userId: account.id },
      })).toBe(0);

      await expect(api.reset(raw, 'AnotherPassword123!'))
        .rejects.toThrow('Invalid or expired password reset token');
    });

    it('allows only one successful concurrent password reset', async () => {
      const account = await user();
      const { api, rawToken } = setup();

      await api.deliver(account.email);

      const raw = rawToken();

      const results = await Promise.allSettled([
        api.reset(raw, 'SyntheticPassword123!'),
        api.reset(raw, 'AnotherPassword123!'),
      ]);

      expect(results.filter(result =>
        result.status === 'fulfilled',
      )).toHaveLength(1);

      expect(results.filter(result =>
        result.status === 'rejected',
      )).toHaveLength(1);

      expect((await prisma.user.findUniqueOrThrow({
        where: { id: account.id },
      })).authVersion).toBe(1);
    });

    it('rejects expired and malformed reset tokens', async () => {
      const account = await user();
      const { api, rawToken } = setup();

      await api.deliver(account.email);

      await prisma.passwordResetToken.update({
        where: { userId: account.id },
        data: {
          createdAt: new Date(Date.now() - 120_000),
          expiresAt: new Date(Date.now() - 60_000),
        },
      });

      await expect(api.reset(
        rawToken(),
        'SyntheticPassword123!',
      )).rejects.toThrow('Invalid or expired password reset token');

      await expect(api.reset(
        'invalid-token',
        'SyntheticPassword123!',
      )).rejects.toThrow('Invalid or expired password reset token');
    });

    it('does not consume a valid token for an invalid password', async () => {
      const account = await user();
      const { api, rawToken } = setup();

      await api.deliver(account.email);

      await expect(api.reset(rawToken(), 'short'))
        .rejects.toThrow('Invalid new password');

      expect(await prisma.passwordResetToken.count({
        where: { userId: account.id },
      })).toBe(1);
    });
  });

  it('initializes existing authentication version semantics', async () => {
    const account = await user();

    expect(account.authVersion).toBe(0);
  });

  it('stores the hashed token with a fifteen-minute lifetime', async () => {
    const account = await user();
    const secret = token();

    const reset = await issue(account.id, secret.hash);

    expect(reset.tokenHash).toBe(secret.hash);
    expect(reset.tokenHash).not.toBe(secret.raw);

    expect(
      reset.expiresAt.getTime() - reset.createdAt.getTime(),
    ).toBe(15 * 60_000);
  });

  it('enforces one reset token per user', async () => {
    const account = await user();

    await issue(account.id);

    await expect(issue(account.id))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('prevents duplicate token hashes across accounts', async () => {
    const first = await user();
    const second = await user();
    const secret = token();

    await issue(first.id, secret.hash);

    await expect(issue(second.id, secret.hash))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects malformed token hashes', async () => {
    const account = await user();

    await expect(
      issue(account.id, 'invalid-hash'),
    ).rejects.toThrow();
  });

  it('rejects invalid expiry ranges', async () => {
    const account = await user();
    const now = new Date();

    await expect(prisma.passwordResetToken.create({
      data: {
        userId: account.id,
        tokenHash: token().hash,
        createdAt: now,
        expiresAt: now,
      },
    })).rejects.toThrow();
  });

  it('allows token replacement without preserving the old hash', async () => {
    const account = await user();
    const first = await issue(account.id);
    const second = token();

    await prisma.passwordResetToken.update({
      where: { userId: account.id },
      data: { tokenHash: second.hash },
    });

    expect(await prisma.passwordResetToken.findUnique({
      where: { tokenHash: first.tokenHash },
    })).toBeNull();

    expect(await prisma.passwordResetToken.findUnique({
      where: { tokenHash: second.hash },
    })).not.toBeNull();
  });

  it('prevents consuming an expired reset token', async () => {
    const account = await user();
    const now = Date.now();

    const reset = await prisma.passwordResetToken.create({
      data: {
        userId: account.id,
        tokenHash: token().hash,
        createdAt: new Date(now - 120_000),
        expiresAt: new Date(now - 60_000),
      },
    });

    const consumed = await prisma.passwordResetToken.deleteMany({
      where: {
        tokenHash: reset.tokenHash,
        expiresAt: { gt: new Date() },
      },
    });

    expect(consumed.count).toBe(0);
  });

  it('allows only one concurrent token consumption', async () => {
    const account = await user();
    const reset = await issue(account.id);

    const consume = () => prisma.$transaction(async tx => {
      const result = await tx.passwordResetToken.deleteMany({
        where: {
          userId: account.id,
          tokenHash: reset.tokenHash,
          expiresAt: { gt: new Date() },
        },
      });

      if (result.count !== 1) return false;

      await tx.user.update({
        where: { id: account.id },
        data: {
          passwordHash: 'synthetic-replaced',
          authVersion: { increment: 1 },
        },
      });

      return true;
    });

    const results = await Promise.all([
      consume(),
      consume(),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    });

    expect(stored.authVersion).toBe(1);
    expect(stored.passwordHash).toBe('synthetic-replaced');

    expect(await prisma.passwordResetToken.count({
      where: { userId: account.id },
    })).toBe(0);
  });

  it('rolls back token consumption if credential update fails', async () => {
    const account = await user();
    const reset = await issue(account.id);

    await expect(prisma.$transaction(async tx => {
      await tx.passwordResetToken.delete({
        where: { userId: account.id },
      });

      await tx.user.update({
        where: { id: account.id },
        data: { authVersion: { increment: 1 } },
      });

      throw new Error('Synthetic transaction failure');
    })).rejects.toThrow('Synthetic transaction failure');

    expect(await prisma.passwordResetToken.findUnique({
      where: { tokenHash: reset.tokenHash },
    })).not.toBeNull();

    expect((await prisma.user.findUniqueOrThrow({
      where: { id: account.id },
    })).authVersion).toBe(0);
  });
});
