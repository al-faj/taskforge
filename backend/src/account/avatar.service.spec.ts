import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import sharp from 'sharp';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AvatarService } from './avatar.service.js';

function setup() {
  const tx = {
    user: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    userAvatar: {
      upsert: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const prisma = {
    $transaction: vi.fn().mockImplementation(
      (fn: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        fn(tx as unknown as Prisma.TransactionClient),
    ),
    userAvatar: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };

  const service = new AvatarService(
    prisma as unknown as PrismaService,
  );

  return { service, prisma, tx };
}

async function image() {
  return sharp({
    create: {
      width: 300,
      height: 300,
      channels: 3,
      background: '#5367a4',
    },
  }).png().toBuffer();
}

describe('avatar storage authorization', () => {
  it('stores a processed image in the dedicated avatar table', async () => {
    const { service, tx } = setup();

    const result = await service.upload(
      'user-1', 4, await image(), 'image/png',
    );

    expect(result.avatarVersion).toEqual(expect.any(String));

    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', authVersion: 4 },
      data: { avatarVersion: result.avatarVersion },
    });

    expect(tx.userAvatar.upsert).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      create: {
        userId: 'user-1',
        bytes: expect.any(Uint8Array),
      },
      update: {
        bytes: expect.any(Uint8Array),
      },
    });
  });

  it('rejects an upload from a revoked session', async () => {
    const { service, tx } = setup();

    tx.user.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.upload(
      'user-1', 3, await image(), 'image/png',
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(tx.userAvatar.upsert).not.toHaveBeenCalled();
  });

  it('removes only the current user avatar', async () => {
    const { service, tx } = setup();

    expect(await service.remove('user-1', 4))
      .toEqual({ avatarVersion: null });

    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', authVersion: 4 },
      data: { avatarVersion: null },
    });

    expect(tx.userAvatar.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
  });

  it('rejects removal from a revoked session', async () => {
    const { service, tx } = setup();

    tx.user.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.remove('user-1', 3))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(tx.userAvatar.deleteMany).not.toHaveBeenCalled();
  });

  it('allows a user to read their own avatar', async () => {
    const { service, prisma } = setup();

    prisma.userAvatar.findFirst.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
    });

    expect(await service.read('user-1', 'user-1'))
      .toEqual(Buffer.from([1, 2, 3]));

    expect(prisma.userAvatar.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { bytes: true },
    });
  });

  it('requires shared organization membership for another user', async () => {
    const { service, prisma } = setup();

    await service.read('viewer-1', 'target-1');

    expect(prisma.userAvatar.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'target-1',
        user: {
          memberships: {
            some: {
              organization: {
                members: {
                  some: {
                    userId: 'viewer-1',
                  },
                },
              },
            },
          },
        },
      },
      select: { bytes: true },
    });
  });

  it('returns no image when the scoped lookup finds nothing', async () => {
    const { service } = setup();

    expect(await service.read('outsider', 'target-1'))
      .toBeNull();
  });
});
