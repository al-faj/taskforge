import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { runAiSerializable } from './ai-planning-transaction.js';

function prismaError(code: string, sqlState?: string) {
  return new Prisma.PrismaClientKnownRequestError('conflict', {
    code,
    clientVersion: 'test',
    meta: sqlState ? { code: sqlState } : undefined,
  });
}

describe('runAiSerializable', () => {
  it.each([
    prismaError('P2034'),
    prismaError('P2010', '40001'),
    prismaError('P2010', '40P01'),
  ])('retries bounded serialization and deadlock conflicts', async (error) => {
    const transaction = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce('ok');

    await expect(
      runAiSerializable({ $transaction: transaction } as never, vi.fn()),
    ).resolves.toBe('ok');
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('returns a static conflict after three serialization failures', async () => {
    const transaction = vi.fn().mockRejectedValue(prismaError('P2034'));

    await expect(
      runAiSerializable({ $transaction: transaction } as never, vi.fn()),
    ).rejects.toEqual(expect.any(ConflictException));
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('does not retry unrelated database errors', async () => {
    const error = prismaError('P2002');
    const transaction = vi.fn().mockRejectedValue(error);

    await expect(
      runAiSerializable({ $transaction: transaction } as never, vi.fn()),
    ).rejects.toBe(error);
    expect(transaction).toHaveBeenCalledOnce();
  });
});
