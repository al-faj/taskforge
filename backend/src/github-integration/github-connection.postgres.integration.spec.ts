import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient, Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { GitHubApiClient } from './github-api.client.js';
import { GitHubSecurityService } from './github-security.service.js';
import { GitHubWebhookIngressService } from './github-webhook-ingress.service.js';
import { GitHubIntegrationService } from './github-integration.service.js';

const databaseUrl = process.env.TASKFORGE_GITHUB_QA_DATABASE_URL;

describe.skipIf(!databaseUrl)(
  'GitHub connection PostgreSQL integration',
  () => {
    let prisma: PrismaClient;
    let sequence = 10000;

    beforeAll(async () => {
      const url = new URL(databaseUrl!);

      if (
        url.protocol !== 'postgresql:' ||
        url.hostname !== '127.0.0.1' ||
        url.pathname !== '/taskforge_github_service_qa' ||
        url.username !== 'github_qa' ||
        !url.port
      ) {
        throw new Error('Unsafe integration test database');
      }

      prisma = new PrismaClient({
        datasourceUrl: databaseUrl,
      });

      await prisma.$connect();
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    async function fixture() {
      const id = randomUUID();

      const user = await prisma.user.create({
        data: {
          name: 'Synthetic QA User',
          email: `${id}@example.invalid`,
          passwordHash: 'synthetic-only',
        },
      });

      const organization = await prisma.organization.create({
        data: {
          name: 'Synthetic QA Organization',
          slug: `qa-${id}`,
        },
      });

      await prisma.organizationMember.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          role: Role.ADMIN,
        },
      });

      const project = await prisma.project.create({
        data: {
          name: 'Synthetic QA Project',
          organizationId: organization.id,
          createdById: user.id,
        },
      });

      return {
        userId: user.id,
        organizationId: organization.id,
        projectId: project.id,
      };
    }

    function setup() {
      const installationId = String(++sequence);
      const repositoryId = String(++sequence);

      const installation = {
        id: installationId,
        appId: '2001',
        account: {
          id: '3001',
          login: 'synthetic-account',
          type: 'User',
        },
        repositorySelection: 'selected',
        suspendedAt: null,
        permissions: {
          contents: 'read',
          metadata: 'read',
          pull_requests: 'read',
        },
      };

      const repository = {
        id: repositoryId,
        ownerLogin: 'synthetic-account',
        name: 'synthetic-repository',
        defaultBranch: 'main',
        isPrivate: true,
        isArchived: false,
      };

      const github = {
        exchangeUserCode: vi.fn().mockResolvedValue('synthetic-user-token'),

        getAuthenticatedUser: vi.fn().mockResolvedValue({ id: '3001' }),

        findUserInstallation: vi.fn().mockResolvedValue(installation),

        getAppInstallation: vi.fn().mockResolvedValue(installation),

        listUserInstallationRepositories: vi
          .fn()
          .mockResolvedValue([repository]),

        createInstallationToken: vi.fn().mockResolvedValue({
          token: 'synthetic-installation-token',
          expiresAt: new Date(Date.now() + 600_000),
        }),

        listInstallationRepositories: vi.fn().mockResolvedValue([repository]),
      };

      const configValues: Record<string, string> = {
        GITHUB_APP_ID: '2001',
        GITHUB_APP_SLUG: 'synthetic-app',
        GITHUB_APP_CLIENT_ID: 'synthetic-client',
        GITHUB_APP_CLIENT_SECRET: 'synthetic-secret',
        GITHUB_CONNECTION_SECRET: 'synthetic-secret'.repeat(4),
        GITHUB_OAUTH_CALLBACK_URL: 'https://example.invalid/callback',
      };

      const config = {
        get: vi.fn((key: string) => configValues[key]),
      };

      const security = {
        isEnabled: vi.fn(() => true),
        createAppJwt: vi.fn(() => 'synthetic-jwt'),
      };

      const service = new GitHubIntegrationService(
        prisma as unknown as PrismaService,
        config as unknown as ConfigService,
        security as unknown as GitHubSecurityService,
        github as unknown as GitHubApiClient,
      );

      return { service, github, installationId, repository };
    }

    async function prepare(
      context: ReturnType<typeof setup>,
      tenant: Awaited<ReturnType<typeof fixture>>,
    ) {
      const result = await context.service.beginConnection(
        tenant.userId,
        tenant.organizationId,
      );

      const state = new URL(result.installationUrl).searchParams.get('state');

      expect(state).toBeTruthy();

      const input = {
        organizationId: tenant.organizationId,
        installationId: context.installationId,
        state: state!,
        code: 'synthetic-code',
      };

      await context.service.prepareAuthorization(tenant.userId, input);

      return input;
    }

    async function sendRevocation(
      context: ReturnType<typeof setup>,
      partial = false,
    ) {
      const secret = 'synthetic-revocation-secret'.repeat(3);

      const values: Record<string, string> = {
        GITHUB_INTEGRATION_ENABLED: 'true',
        GITHUB_WEBHOOK_ENABLED: 'true',
        GITHUB_WEBHOOK_SECRET: secret,
        GITHUB_WEBHOOK_ACTIVE_KEY_ID: 'qa',
        GITHUB_WEBHOOK_ENCRYPTION_KEYS: JSON.stringify([
          ['qa', randomBytes(32).toString('base64')],
        ]),
      };

      const config = {
        get: (key: string) => values[key],
      } as unknown as ConfigService;

      const ingress = new GitHubWebhookIngressService(
        prisma as unknown as PrismaService,
        config,
        new GitHubSecurityService(config),
      );

      const raw = Buffer.from(JSON.stringify({
        installation: {
          id: Number(context.installationId),
          app_id: 2001,
          account: { id: 3001 },
        },
        ...(partial
          ? {
              action: 'removed',
              repository_selection: 'selected',
              repositories_added: [],
              repositories_removed: [
                { id: Number(context.repository.id) },
              ],
            }
          : { action: 'deleted' }),
      }));

      return ingress.accept(raw, {
        eventName: partial
          ? 'installation_repositories'
          : 'installation',
        deliveryId: randomUUID(),
        signature:
          'sha256=' +
          createHmac('sha256', secret).update(raw).digest('hex'),
      });
    }

    it('rejects first-time connection proof after signed revocation', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          expect(await sendRevocation(context)).toBe('ignored');
          return [context.repository];
        },
      );

      await expect(
        context.service.completeConnection(tenant.userId, input),
      ).rejects.toMatchObject({
        message: 'Invalid or expired GitHub connection attempt',
      });

      expect(
        await prisma.gitHubInstallation.count({
          where: { githubInstallationId: context.installationId },
        }),
      ).toBe(0);
    });

    it('rejects reconnect proof after accepted partial revocation', async () => {
      const tenant = await fixture();
      const context = setup();

      const initial = await prepare(context, tenant);

      await context.service.completeConnection(
        tenant.userId,
        initial,
      );

      const pending = await prepare(context, tenant);

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          expect(await sendRevocation(context, true)).toBe('accepted');
          return [context.repository];
        },
      );

      await expect(
        context.service.completeConnection(tenant.userId, pending),
      ).rejects.toMatchObject({
        message: 'Invalid or expired GitHub connection attempt',
      });
    });

    it('reconnects an existing installation without restoring old mappings', async () => {
      const tenant = await fixture();
      const context = setup();

      const connection = await context.service.completeConnection(
        tenant.userId,
        await prepare(context, tenant),
      );

      await context.service.linkRepository(tenant.userId, {
        organizationId: tenant.organizationId,
        projectId: tenant.projectId,
        repositoryId: connection.repositories[0]!.id,
      });

      await context.service.disconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      const start = await context.service.beginReconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      const url = new URL(start.authorizationUrl);

      expect(url.origin).toBe('https://github.com');
      expect(url.pathname).toBe('/login/oauth/authorize');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(start.installationId).toBe(context.installationId);

      const input = {
        organizationId: tenant.organizationId,
        installationId: start.installationId,
        state: url.searchParams.get('state')!,
        code: 'synthetic-reconnect-code',
      };

      const connected = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      expect(connected.id).toBe(connection.id);
      expect(connected.status).toBe('ACTIVE');
      expect(connected.repositories[0]!.projectIds).toEqual([]);

      await expect(
        context.service.completeConnection(tenant.userId, input),
      ).rejects.toThrow('Invalid or expired GitHub connection attempt');
    });

    it('rejects cross-tenant and non-admin reconnect requests', async () => {
      const tenant = await fixture();
      const other = await fixture();
      const context = setup();

      const connection = await context.service.completeConnection(
        tenant.userId,
        await prepare(context, tenant),
      );

      await context.service.disconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      await expect(
        context.service.beginReconnect(
          other.userId,
          other.organizationId,
          connection.id,
        ),
      ).rejects.toThrow('GitHub connection not found');

      await prisma.organizationMember.updateMany({
        where: {
          userId: tenant.userId,
          organizationId: tenant.organizationId,
        },
        data: { role: Role.EMPLOYEE },
      });

      await expect(
        context.service.beginReconnect(
          tenant.userId,
          tenant.organizationId,
          connection.id,
        ),
      ).rejects.toThrow('Only organization admins can connect GitHub');
    });

    it('rejects reconnection while GitHub installation remains suspended', async () => {
      const tenant = await fixture();
      const context = setup();

      const connection = await context.service.completeConnection(
        tenant.userId,
        await prepare(context, tenant),
      );

      await context.service.disconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      const start = await context.service.beginReconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      const remote = await context.github.getAppInstallation();

      context.github.getAppInstallation.mockResolvedValueOnce({
        ...remote,
        suspendedAt: new Date().toISOString(),
      });

      await expect(
        context.service.completeConnection(tenant.userId, {
          organizationId: tenant.organizationId,
          installationId: start.installationId,
          state: new URL(start.authorizationUrl).searchParams.get('state')!,
          code: 'synthetic-suspended-code',
        }),
      ).rejects.toThrow('GitHub installation could not be verified');

      const stored = await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: connection.id },
      });

      expect(stored.status).toBe('DISCONNECTED');
    });

    it.each(['PENDING', 'DEAD_LETTER'] as const)(
      'blocks reconnect and repository linking with lifecycle status %s',
      async (status) => {
      const tenant = await fixture();
      const context = setup();

      const connection = await context.service.completeConnection(
        tenant.userId,
        await prepare(context, tenant),
      );

      const stored = await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: connection.id },
      });

      await prisma.gitHubWebhookDelivery.create({
        data: {
          id: randomUUID(),
          organizationId: tenant.organizationId,
          installationId: connection.id,
          githubDeliveryId: randomUUID(),
          connectionGeneration: stored.connectionGeneration,
          eventName: 'installation_repositories',
          payloadDigest: 'a'.repeat(64),
          status,
          terminalAt: status === 'DEAD_LETTER' ? new Date() : null,
          encryptedPayload: Buffer.alloc(64),
          encryptionKeyId: 'v1',
        },
      });

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId: connection.repositories[0]!.id,
        }),
      ).rejects.toThrow(
        'GitHub repository access could not be verified',
      );

      const input = await prepare(context, tenant);

      await expect(
        context.service.completeConnection(tenant.userId, input),
      ).rejects.toThrow(
        'Invalid or expired GitHub connection attempt',
      );

      const latest = await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: connection.id },
      });

      expect(latest.connectionGeneration)
        .toBe(stored.connectionGeneration);

      expect(
        await prisma.gitHubProjectRepository.count({
          where: {
            organizationId: tenant.organizationId,
          },
        }),
      ).toBe(0);
    });

    it('persists verified installation and rejects state replay', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      expect(connection.organizationId).toBe(tenant.organizationId);

      expect(connection.repositories).toHaveLength(1);

      expect(
        await prisma.gitHubInstallation.count({
          where: {
            githubInstallationId: context.installationId,
            organizationId: tenant.organizationId,
          },
        }),
      ).toBe(1);

      await expect(
        context.service.completeConnection(tenant.userId, input),
      ).rejects.toMatchObject({
        message: 'Invalid or expired GitHub connection attempt',
      });

      expect(context.github.exchangeUserCode).toHaveBeenCalledTimes(1);
    });

    it('prevents concurrent claims by different tenants', async () => {
      const first = await fixture();
      const second = await fixture();
      const context = setup();

      const inputA = await prepare(context, first);
      const inputB = await prepare(context, second);

      const results = await Promise.allSettled([
        context.service.completeConnection(first.userId, inputA),
        context.service.completeConnection(second.userId, inputB),
      ]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);

      const claims = await prisma.gitHubInstallation.findMany({
        where: {
          githubInstallationId: context.installationId,
        },
      });

      expect(claims).toHaveLength(1);

      const winner = results[0]?.status === 'fulfilled' ? first : second;

      expect(claims[0]?.organizationId).toBe(winner.organizationId);

      expect(
        await prisma.gitHubRepository.count({
          where: {
            githubRepositoryId: context.repository.id,
            organizationId: winner.organizationId,
          },
        }),
      ).toBe(1);
    });

    it('accepts only one simultaneous completion of the same state', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const results = await Promise.allSettled([
        context.service.completeConnection(tenant.userId, input),
        context.service.completeConnection(tenant.userId, input),
      ]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);

      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);

      expect(
        await prisma.gitHubInstallation.count({
          where: {
            githubInstallationId: context.installationId,
          },
        }),
      ).toBe(1);

      expect(
        await prisma.gitHubConnectionAttempt.count({
          where: {
            organizationId: tenant.organizationId,
            consumedAt: { not: null },
          },
        }),
      ).toBe(1);
    });

    it('removes stale project mappings when repository access is revoked', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      const repositoryId = connection.repositories[0]!.id;

      await context.service.linkRepository(tenant.userId, {
        organizationId: tenant.organizationId,
        projectId: tenant.projectId,
        repositoryId,
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(1);

      context.github.listUserInstallationRepositories.mockResolvedValue([]);

      context.github.listInstallationRepositories.mockResolvedValue([]);

      const secondInput = await prepare(context, tenant);

      await context.service.completeConnection(tenant.userId, secondInput);

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);

      const removed = await prisma.gitHubRepository.findUniqueOrThrow({
        where: { id: repositoryId },
      });

      expect(removed.status).toBe('REMOVED');

      context.github.listUserInstallationRepositories.mockResolvedValue([
        context.repository,
      ]);

      context.github.listInstallationRepositories.mockResolvedValue([
        context.repository,
      ]);

      const thirdInput = await prepare(context, tenant);

      await context.service.completeConnection(tenant.userId, thirdInput);

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);
    });

    it('rejects expired connection state in the database', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      await prisma.gitHubConnectionAttempt.updateMany({
        where: {
          organizationId: tenant.organizationId,
        },
        data: {
          createdAt: new Date(Date.now() - 1_200_000),
          expiresAt: new Date(Date.now() - 600_000),
        },
      });

      await expect(
        context.service.completeConnection(tenant.userId, input),
      ).rejects.toMatchObject({
        message: 'Invalid or expired GitHub connection attempt',
      });

      expect(context.github.exchangeUserCode).not.toHaveBeenCalled();
    });

    it('links repositories and removes mappings on disconnect', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      const repositoryId = connection.repositories[0]!.id;

      await context.service.linkRepository(tenant.userId, {
        organizationId: tenant.organizationId,
        projectId: tenant.projectId,
        repositoryId,
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(1);

      await context.service.disconnect(
        tenant.userId,
        tenant.organizationId,
        connection.id,
      );

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);

      const stored = await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: connection.id },
      });

      expect(stored.status).toBe('DISCONNECTED');
      expect(stored.disconnectedAt).not.toBeNull();
    });

    it('cannot restore access with provider proof obtained before revocation', async () => {
      const tenant = await fixture();
      const context = setup();
      const firstInput = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        firstInput,
      );

      const staleInput = await prepare(context, tenant);

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          await context.service.disconnect(
            tenant.userId,
            tenant.organizationId,
            connection.id,
          );

          return [context.repository];
        },
      );

      await expect(
        context.service.completeConnection(tenant.userId, staleInput),
      ).rejects.toMatchObject({
        message: 'Invalid or expired GitHub connection attempt',
      });

      const stored = await prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: connection.id },
      });

      expect(stored.status).toBe('DISCONNECTED');
      expect(
        await prisma.gitHubConnectionAttempt.count({
          where: {
            organizationId: tenant.organizationId,
            consumedAt: null,
          },
        }),
      ).toBe(0);
    });

    it('rejects linking a repository archived after connection', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);
      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      context.github.listInstallationRepositories.mockResolvedValueOnce([
        {
          ...context.repository,
          isArchived: true,
        },
      ]);

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId: connection.repositories[0]!.id,
        }),
      ).rejects.toMatchObject({
        message: 'GitHub repository access could not be verified',
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { organizationId: tenant.organizationId },
        }),
      ).toBe(0);
    });

    it('rechecks installation identity before repository linking', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);
      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      context.github.getAppInstallation.mockResolvedValueOnce({
        id: context.installationId,
        appId: '2001',
        account: {
          id: '9999',
          login: 'different-account',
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
      });

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId: connection.repositories[0]!.id,
        }),
      ).rejects.toMatchObject({
        message: 'GitHub repository access could not be verified',
      });
    });

    it('rejects linking if disconnected during provider verification', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      const repositoryId = connection.repositories[0]!.id;

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          await context.service.disconnect(
            tenant.userId,
            tenant.organizationId,
            connection.id,
          );

          return [context.repository];
        },
      );

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId,
        }),
      ).rejects.toMatchObject({
        message: 'GitHub repository not found',
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);
    });

    it('rejects stale linking proof after reconnection', async () => {
      const tenant = await fixture();
      const context = setup();

      const input = await prepare(context, tenant);
      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      const repositoryId = connection.repositories[0]!.id;

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          await context.service.disconnect(
            tenant.userId,
            tenant.organizationId,
            connection.id,
          );

          const freshInput = await prepare(context, tenant);

          await context.service.completeConnection(
            tenant.userId,
            freshInput,
          );

          return [context.repository];
        },
      );

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId,
        }),
      ).rejects.toMatchObject({
        message: 'GitHub repository access could not be verified',
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);
    });

    it('rejects linking if authorization is revoked during verification', async () => {
      const tenant = await fixture();
      const context = setup();
      const input = await prepare(context, tenant);

      const connection = await context.service.completeConnection(
        tenant.userId,
        input,
      );

      const repositoryId = connection.repositories[0]!.id;

      context.github.listInstallationRepositories.mockImplementationOnce(
        async () => {
          await prisma.organizationMember.update({
            where: {
              userId_organizationId: {
                userId: tenant.userId,
                organizationId: tenant.organizationId,
              },
            },
            data: { role: Role.EMPLOYEE },
          });

          return [context.repository];
        },
      );

      await expect(
        context.service.linkRepository(tenant.userId, {
          organizationId: tenant.organizationId,
          projectId: tenant.projectId,
          repositoryId,
        }),
      ).rejects.toMatchObject({
        message:
          'Only admins and project managers can link GitHub repositories',
      });

      expect(
        await prisma.gitHubProjectRepository.count({
          where: { repositoryId },
        }),
      ).toBe(0);
    });
  },
);
