import type { PrismaService } from '../prisma/prisma.service.js';

export async function isCurrentAuthVersion(
  prisma: PrismaService,
  userId: string,
  claim: unknown,
): Promise<boolean> {
  // Legacy tokens without an av claim are valid only
  // for accounts whose authentication version is still zero.
  const version = claim === undefined ? 0 : claim;

  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 0
  ) {
    return false;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { authVersion: true },
  });

  return user !== null && user.authVersion === version;
}
