import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  hashPassword,
  verifyPassword,
} from '../auth/password.util.js';
import { AccountService } from './account.service.js';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

const oldPassword = 'SyntheticAccount123!';
const newPassword = 'SyntheticChanged456!';

describe.skipIf(!url)('Account security PostgreSQL', () => {
  let prisma: PrismaClient;
  let service: AccountService;
  let originalHash: string;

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

    service = new AccountService(
      prisma as unknown as PrismaService,
    );

    originalHash = await hashPassword(oldPassword);
  }, 20000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function account() {
    return prisma.user.create({
      data: {
        name: 'Synthetic Account',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: originalHash,
      },
    });
  }

  it('updates only the authenticated profile', async () => {
    const a = await account();
    const b = await account();

    const result = await service.updateProfile(a.id, {
      name: 'Updated Account',
    });

    expect(result.name).toBe('Updated Account');
    expect(result.email).toBe(a.email);
    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('authVersion');

    const other = await prisma.user.findUniqueOrThrow({
      where: { id: b.id },
    });

    expect(other.name).toBe(b.name);
  });

  it('rejects invalid profile names', async () => {
    const a = await account();

    await expect(service.updateProfile(a.id, {
      name: '<script>',
    })).rejects.toThrow();
  });

  it('rejects an incorrect current password', async () => {
    const a = await account();

    await expect(service.changePassword(a.id, {
      currentPassword: 'incorrect-password',
      newPassword,
    })).rejects.toThrow();

    const unchanged = await prisma.user.findUniqueOrThrow({
      where: { id: a.id },
    });

    expect(unchanged.passwordHash).toBe(a.passwordHash);
    expect(unchanged.authVersion).toBe(a.authVersion);
  });

  it('rejects weak passwords and oversized UTF-8 passwords', async () => {
    const a = await account();

    for (const password of ['short', 'é'.repeat(40)]) {
      await expect(service.changePassword(a.id, {
        currentPassword: oldPassword,
        newPassword: password,
      })).rejects.toThrow();
    }
  });

  it('changes the password and invalidates recovery tokens', async () => {
    const a = await account();

    await prisma.passwordResetToken.create({
      data: {
        userId: a.id,
        tokenHash: randomBytes(32).toString('hex'),
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 900000),
      },
    });

    expect(await service.changePassword(a.id, {
      currentPassword: oldPassword,
      newPassword,
    })).toBe(true);

    const updated = await prisma.user.findUniqueOrThrow({
      where: { id: a.id },
    });

    expect(updated.authVersion).toBe(a.authVersion + 1);

    expect(await verifyPassword(
      newPassword,
      updated.passwordHash,
    )).toBe(true);

    expect(await verifyPassword(
      oldPassword,
      updated.passwordHash,
    )).toBe(false);

    expect(await prisma.passwordResetToken.count({
      where: { userId: a.id },
    })).toBe(0);
  }, 20000);

  it('prevents concurrent password changes from overwriting each other', async () => {
    const a = await account();

    const results = await Promise.allSettled([
      service.changePassword(a.id, {
        currentPassword: oldPassword,
        newPassword,
      }),
      service.changePassword(a.id, {
        currentPassword: oldPassword,
        newPassword: 'SyntheticAlternative789!',
      }),
    ]);

    expect(results.filter(
      result => result.status === 'fulfilled',
    )).toHaveLength(1);

    const updated = await prisma.user.findUniqueOrThrow({
      where: { id: a.id },
    });

    expect(updated.authVersion).toBe(a.authVersion + 1);
  }, 20000);

  it('requires password confirmation to revoke every session', async () => {
    const a = await account();

    await expect(service.signOutAllDevices(a.id, {
      password: 'incorrect-password',
    })).rejects.toThrow();

    expect(await service.signOutAllDevices(a.id, {
      password: oldPassword,
    })).toBe(true);

    const updated = await prisma.user.findUniqueOrThrow({
      where: { id: a.id },
    });

    expect(updated.authVersion).toBe(a.authVersion + 1);
    expect(updated.passwordHash).toBe(a.passwordHash);
  }, 20000);
});
