import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { GitHubApiClient } from './github-api.client.js';
import type { GitHubSecurityService } from './github-security.service.js';
import { GitHubIntegrationService } from './github-integration.service.js';

describe('GitHubIntegrationService access control', () => {
  const userId = 'user-1';
  const organizationId = 'organization-1';

  const prisma = {
    organizationMember: {
      findUnique: vi.fn(),
    },
    gitHubInstallation: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const security = {
    isEnabled: vi.fn(),
  };

  let service: GitHubIntegrationService;

  beforeEach(() => {
    vi.resetAllMocks();

    security.isEnabled.mockReturnValue(true);
    prisma.gitHubInstallation.findMany.mockResolvedValue([]);

    service = new GitHubIntegrationService(
      prisma as unknown as PrismaService,
      {} as ConfigService,
      security as unknown as GitHubSecurityService,
      {} as GitHubApiClient,
    );
  });

  it('rejects disabled integration before database access', async () => {
    security.isEnabled.mockReturnValue(false);

    await expect(
      service.listConnections(userId, organizationId),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(prisma.organizationMember.findUnique)
      .not.toHaveBeenCalled();

    expect(prisma.gitHubInstallation.findMany)
      .not.toHaveBeenCalled();
  });

  it('rejects users outside the requested organization', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue(null);

    await expect(
      service.listConnections(userId, organizationId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.gitHubInstallation.findMany)
      .not.toHaveBeenCalled();
  });

  it.each([Role.EMPLOYEE, Role.MANAGER])(
    'denies organization-wide repository inventory to %s',
    async (role) => {
      prisma.organizationMember.findUnique.mockResolvedValue({ role });

      await expect(
        service.listConnections(userId, organizationId),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.gitHubInstallation.findMany)
        .not.toHaveBeenCalled();
    },
  );

  it('allows admin inventory scoped to the requested tenant', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      role: Role.ADMIN,
    });

    await expect(
      service.listConnections(userId, organizationId),
    ).resolves.toEqual([]);

    expect(prisma.organizationMember.findUnique)
      .toHaveBeenCalledWith({
        where: {
          userId_organizationId: { userId, organizationId },
        },
        select: { role: true },
      });

    expect(prisma.gitHubInstallation.findMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: { organizationId },
      }));
  });

  it.each([Role.EMPLOYEE, Role.MANAGER])(
    'prevents %s from disconnecting an installation',
    async (role) => {
      prisma.organizationMember.findUnique.mockResolvedValue({ role });

      await expect(
        service.disconnect(userId, organizationId, 'connection-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
});
