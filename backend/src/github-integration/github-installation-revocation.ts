import type { Prisma } from '@prisma/client';

/**
 * Caller must hold the tenant-scoped installation row lock.
 * All revocation effects belong to the caller's transaction.
 */
export async function revokeGitHubInstallation(
  tx: Prisma.TransactionClient,
  organizationId: string,
  installationId: string,
): Promise<boolean> {
  const now = new Date();

  // Any OAuth proof obtained before this revocation must never be able to
  // reactivate access. Invalidate every unfinished tenant attempt because an
  // attempt without a candidate installation cannot yet be narrowed safely.
  await tx.gitHubConnectionAttempt.updateMany({
    where: {
      organizationId,
      consumedAt: null,
    },
    data: { consumedAt: now },
  });

  await tx.gitHubProjectRepository.deleteMany({
    where: {
      organizationId,
      repository: {
        installationId,
        organizationId,
      },
    },
  });

  await tx.gitHubRepository.updateMany({
    where: {
      organizationId,
      installationId,
    },
    data: {
      status: 'DISCONNECTED',
      removedAt: now,
    },
  });

  const updated = await tx.gitHubInstallation.updateMany({
    where: {
      id: installationId,
      organizationId,
      status: 'ACTIVE',
    },
    data: {
      status: 'DISCONNECTED',
      disconnectedAt: now,
      reconciliationToken: null,
      reconciliationLockedAt: null,
    },
  });

  return updated.count === 1;
}
