import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

const MAX_SERIALIZABLE_ATTEMPTS = 3;

export function isRetryableAiTransactionError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && (
    error.code === 'P2034' ||
    (error.code === 'P2010' &&
      (error.meta?.code === '40001' || error.meta?.code === '40P01'))
  );
}

export async function runAiSerializable<T>(
  prisma: PrismaService,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < MAX_SERIALIZABLE_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (isRetryableAiTransactionError(error)) {
        if (attempt + 1 < MAX_SERIALIZABLE_ATTEMPTS) continue;
        throw new ConflictException(
          'Concurrent planning update detected; refresh and try again',
        );
      }
      throw error;
    }
  }

  throw new ConflictException(
    'Concurrent planning update detected; refresh and try again',
  );
}
