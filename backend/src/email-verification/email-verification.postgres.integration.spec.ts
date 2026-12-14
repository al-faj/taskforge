import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { EmailService } from '../email/email.service.js';
import { hashPassword } from '../auth/password.util.js';
import { EmailVerificationService } from './email-verification.service.js';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;
const password = 'SyntheticVerification123!';

describe.skipIf(!url)('Email verification PostgreSQL', () => {
  let prisma: PrismaClient;
  let passwordHash: string;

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

    passwordHash = await hashPassword(password);
  }, 20000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function account(required = true) {
    return prisma.user.create({
      data: {
        name: 'Synthetic Verification User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash,
        emailVerificationRequired: required,
      },
    });
  }

  function setup() {
    const send = vi.fn(async (_message: {
      to: string;
      text: string;
    }) => undefined);

    const service = new EmailVerificationService(
      prisma as unknown as PrismaService,
      new ConfigService({
        FRONTEND_URL: 'https://taskforge.example.invalid',
        NODE_ENV: 'test',
      }),
      { send } as unknown as EmailService,
    );

    function rawToken() {
      const match = send.mock.calls[0][0].text.match(
        /https:\/\/taskforge\.example\.invalid\/verify-email#token=([a-f0-9]{64})/,
      );

      if (!match) throw new Error('Missing verification token');

      return match[1];
    }

    return { service, send, rawToken };
  }

  it('preserves the unverified legacy account state', async () => {
    const user = await prisma.user.create({
      data: {
        name: 'Legacy Synthetic User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash,
      },
    });

    expect(user.emailVerifiedAt).toBeNull();
    expect(user.emailVerificationRequired).toBe(false);
  });

  it('stores only a hash of the verification token', async () => {
    const user = await account();
    const { service, rawToken } = setup();

    await service.deliver(user.email);

    const token = rawToken();

    const stored = await prisma.emailVerificationToken.findUniqueOrThrow({
      where: { userId: user.id },
    });

    expect(stored.tokenHash).not.toBe(token);

    expect(stored.tokenHash).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
  });

  it('suppresses duplicate email requests during cooldown', async () => {
    const user = await account();
    const { service, send } = setup();

    await Promise.all([
      service.deliver(user.email),
      service.deliver(user.email),
    ]);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send email to unknown or verified accounts', async () => {
    const user = await account();
    const { service, send } = setup();

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date() },
    });

    await service.deliver(user.email);
    await service.deliver('unknown@example.invalid');

    expect(send).not.toHaveBeenCalled();
  });

  it('requires the correct account password', async () => {
    const user = await account();
    const { service, rawToken } = setup();

    await service.deliver(user.email);

    await expect(service.verify(
      rawToken(),
      'IncorrectPassword123!',
    )).rejects.toThrow();

    expect(await prisma.emailVerificationToken.count({
      where: { userId: user.id },
    })).toBe(1);
  });

  it('verifies the account and consumes the token exactly once', async () => {
    const user = await account();
    const { service, rawToken } = setup();

    await service.deliver(user.email);

    const token = rawToken();

    expect(await service.verify(token, password)).toBe(true);

    const updated = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });

    expect(updated.emailVerifiedAt).toBeInstanceOf(Date);

    await expect(
      service.verify(token, password),
    ).rejects.toThrow();
  });

  it('rejects expired verification tokens', async () => {
    const user = await account();
    const { service } = setup();
    const token = randomBytes(32).toString('hex');

    await prisma.emailVerificationToken.create({
      data: {
        userId: user.id,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        createdAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() - 1800000),
      },
    });

    await expect(
      service.verify(token, password),
    ).rejects.toThrow();
  });

  it('allows only one concurrent verification', async () => {
    const user = await account();
    const { service, rawToken } = setup();

    await service.deliver(user.email);

    const token = rawToken();

    const results = await Promise.allSettled([
      service.verify(token, password),
      service.verify(token, password),
    ]);

    expect(results.filter(
      result => result.status === 'fulfilled',
    )).toHaveLength(1);
  }, 20000);
});
