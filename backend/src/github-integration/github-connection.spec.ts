import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { GitHubApiClient } from './github-api.client.js';
import type { GitHubSecurityService } from './github-security.service.js';
import { GitHubIntegrationService } from './github-integration.service.js';
import {
  hashGitHubConnectionState,
  deriveGitHubPkceVerifier,
  createGitHubPkceChallenge,
} from './github-connection-state.js';

describe('GitHub OAuth connection security', () => {
  const userId = 'qa-user';
  const organizationId = 'qa-org';

  const input = {
    organizationId,
    installationId: '1001',
    state: 'a'.repeat(43),
    code: 'synthetic-code',
  };

  const secret = 'synthetic-connection-secret'.repeat(3);

  const values: Record<string, string> = {
    GITHUB_APP_ID: '2001',
    GITHUB_APP_CLIENT_ID: 'synthetic-client',
    GITHUB_APP_CLIENT_SECRET: 'synthetic-client-secret',
    GITHUB_CONNECTION_SECRET: secret,
    GITHUB_OAUTH_CALLBACK_URL: 'https://example.invalid/callback',
  };

  const config = {
    get: vi.fn((key: string) => values[key]),
  };

  const prisma = {
    organizationMember: {
      findUnique: vi.fn(),
    },
    gitHubConnectionAttempt: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const github = {
    exchangeUserCode: vi.fn(),
    getAuthenticatedUser: vi.fn(),
    findUserInstallation: vi.fn(),
    getAppInstallation: vi.fn(),
    getOrganizationMembership: vi.fn(),
    listUserInstallationRepositories: vi.fn(),
    createInstallationToken: vi.fn(),
    listInstallationRepositories: vi.fn(),
  };

  const security = {
    isEnabled: vi.fn(),
    createAppJwt: vi.fn(),
  };

  const installation = {
    id: '1001',
    appId: '2001',
    account: {
      id: '3001',
      login: 'qa-account',
      type: 'User',
    },
    repositorySelection: 'selected',
    suspendedAt: null,
    permissions: {
      contents: 'read',
      members: 'read',
      metadata: 'read',
      pull_requests: 'read',
    },
  };

  let service: GitHubIntegrationService;

  beforeEach(() => {
    vi.resetAllMocks();

    security.isEnabled.mockReturnValue(true);
    security.createAppJwt.mockReturnValue('synthetic-jwt');

    prisma.organizationMember.findUnique.mockResolvedValue({
      role: Role.ADMIN,
    });

    prisma.gitHubConnectionAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1',
    });

    prisma.gitHubConnectionAttempt.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
    });

    prisma.gitHubConnectionAttempt.updateMany.mockResolvedValue({
      count: 1,
    });

    github.exchangeUserCode.mockResolvedValue('synthetic-user-token');
    github.getAuthenticatedUser.mockResolvedValue({ id: '3001' });
    github.findUserInstallation.mockResolvedValue(installation);
    github.getAppInstallation.mockResolvedValue(installation);

    github.listUserInstallationRepositories.mockResolvedValue([
      { id: '4001' },
    ]);

    github.createInstallationToken.mockResolvedValue({
      token: 'synthetic-installation-token',
      expiresAt: new Date(Date.now() + 60_000),
    });

    github.listInstallationRepositories.mockResolvedValue([
      { id: '4001' },
    ]);

    service = new GitHubIntegrationService(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService,
      security as unknown as GitHubSecurityService,
      github as unknown as GitHubApiClient,
    );
  });

  it('rejects non-admin connection attempts', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      role: Role.MANAGER,
    });

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'Only organization admins can connect GitHub',
    });

    expect(github.exchangeUserCode).not.toHaveBeenCalled();
  });

  it('requires matching unused, unexpired tenant-bound state', async () => {
    prisma.gitHubConnectionAttempt.findFirst.mockResolvedValue(null);

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'Invalid or expired GitHub connection attempt',
    });

    expect(prisma.gitHubConnectionAttempt.findFirst)
      .toHaveBeenCalledWith({
        where: {
          stateHash: hashGitHubConnectionState(input.state),
          organizationId,
          requestedByUserId: userId,
          candidateInstallationId: input.installationId,
          authorizationStartedAt: { not: null },
          consumedAt: null,
          expiresAt: { gt: expect.any(Date) },
        },
      });

    expect(github.exchangeUserCode).not.toHaveBeenCalled();
  });

  it('rejects already-prepared or invalid authorization state', async () => {
    prisma.gitHubConnectionAttempt.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      service.prepareAuthorization(userId, input),
    ).rejects.toMatchObject({
      message: 'Invalid or expired GitHub connection attempt',
    });
  });

  it('generates the correct PKCE S256 authorization URL', async () => {
    const result = await service.prepareAuthorization(userId, input);
    const url = new URL(result.authorizationUrl);

    expect(url.origin).toBe('https://github.com');
    expect(url.searchParams.get('state')).toBe(input.state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    expect(url.searchParams.get('code_challenge')).toBe(
      createGitHubPkceChallenge(
        deriveGitHubPkceVerifier(input.state, secret),
      ),
    );

    expect(url.searchParams.has('client_secret')).toBe(false);
    expect(url.searchParams.has('code_verifier')).toBe(false);
  });

  it('rejects installations unavailable to the GitHub user', async () => {
    github.findUserInstallation.mockResolvedValue(null);

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub installation could not be verified',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects mismatched personal installation ownership', async () => {
    github.getAuthenticatedUser.mockResolvedValue({ id: '9999' });

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub installation could not be verified',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects mismatched GitHub application IDs', async () => {
    github.getAppInstallation.mockResolvedValue({
      ...installation,
      appId: '9999',
    });

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub installation could not be verified',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects suspended installations', async () => {
    github.getAppInstallation.mockResolvedValue({
      ...installation,
      suspendedAt: new Date(),
    });

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toBeDefined();

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects unexpected write permissions', async () => {
    github.getAppInstallation.mockResolvedValue({
      ...installation,
      permissions: {
        ...installation.permissions,
        contents: 'write',
      },
    });

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub permissions do not match the approved read-only scope',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'active', role: 'member' },
    { state: 'pending', role: 'admin' },
  ])('rejects unauthorized organization membership: %j', async (membership) => {
    const orgInstallation = {
      ...installation,
      account: {
        ...installation.account,
        type: 'Organization',
      },
    };

    github.findUserInstallation.mockResolvedValue(orgInstallation);
    github.getAppInstallation.mockResolvedValue(orgInstallation);
    github.getOrganizationMembership.mockResolvedValue(membership);

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub installation could not be verified',
    });

    expect(github.createInstallationToken).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects repositories not accessible to the GitHub user', async () => {
    github.listUserInstallationRepositories.mockResolvedValue([
      { id: '9999' },
    ]);

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub repository access could not be verified',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('redacts external provider errors and token details', async () => {
    github.exchangeUserCode.mockRejectedValue(
      new Error('SECRET-TOKEN-SHOULD-NOT-LEAK'),
    );

    await expect(
      service.completeConnection(userId, input),
    ).rejects.toMatchObject({
      message: 'GitHub installation could not be verified',
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
