import { GitHubAnalyticsApiService } from './github-analytics-api.service.js';
import { GitHubContributionAnalyticsService } from './github-contribution-analytics.service.js';
import { GitHubContributionHandler } from './github-contribution.handler.js';
import { GitHubReconciliationService } from './github-reconciliation.service.js';
import {
  GitHubApiError,
  type GitHubApiClient,
  type GitHubInstallationSnapshot,
} from './github-api.client.js';
import { GitHubLifecycleHandler } from './github-lifecycle.handler.js';
import { GitHubWebhookRecoveryService } from './github-webhook-recovery.service.js';
import type { GitHubWebhookQueueService } from './github-webhook-queue.service.js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient, type Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubSecurityService } from './github-security.service.js';
import { GitHubWebhookIngressService } from './github-webhook-ingress.service.js';
import {
  GitHubWebhookProcessingService,
  GITHUB_PROCESSING_LEASE_MS,
} from './github-webhook-processing.service.js';

const databaseUrl = process.env.TASKFORGE_GITHUB_QA_DATABASE_URL;

describe.skipIf(!databaseUrl)('GitHub webhook PostgreSQL processing', () => {
  let prisma: PrismaClient;
  let sequence = 60000;

  const secret = 'synthetic-webhook-secret'.repeat(3);

  const values: Record<string, string> = {
    GITHUB_INTEGRATION_ENABLED: 'true',
    GITHUB_WEBHOOK_ENABLED: 'true',
    GITHUB_WEBHOOK_SECRET: secret,
    GITHUB_WEBHOOK_ACTIVE_KEY_ID: 'v1',
    GITHUB_WEBHOOK_ENCRYPTION_KEYS: JSON.stringify([
      ['v1', randomBytes(32).toString('base64')],
    ]),
  };

  const config = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;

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

    prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function fixture() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic QA User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'synthetic-only',
      },
    });

    const organization = await prisma.organization.create({
      data: {
        name: 'Synthetic QA Organization',
        slug: `qa-${randomUUID()}`,
      },
    });

    await prisma.organizationMember.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: 'ADMIN',
      },
    });

    const installation = await prisma.gitHubInstallation.create({
      data: {
        organizationId: organization.id,
        githubInstallationId: String(++sequence),
        githubAppId: '2001',
        githubAccountId: '3001',
        accountLogin: 'synthetic-account',
        accountType: 'USER',
        repositorySelection: 'SELECTED',
        permissions: {
          contents: 'read',
          members: 'read',
          metadata: 'read',
          pull_requests: 'read',
        },
        connectedByUserId: user.id,
        lastVerifiedAt: new Date(),
      },
    });

    const repository = await prisma.gitHubRepository.create({
      data: {
        organizationId: organization.id,
        installationId: installation.id,
        githubRepositoryId: String(++sequence),
        ownerLogin: 'synthetic-account',
        name: 'synthetic-repository',
        isPrivate: true,
      },
    });

    const queuedTaskId = randomUUID();

    const raw = Buffer.from(
      JSON.stringify({
        installation: {
          id: Number(installation.githubInstallationId),
        },
        repository: {
          id: Number(repository.githubRepositoryId),
        },
        ref: 'refs/heads/main',
        before: 'a'.repeat(40),
        after: 'b'.repeat(40),
        deleted: false,
        commits: [
          {
            id: 'f'.repeat(40),
            timestamp: '2026-12-08T12:00:00Z',
            message: `[task:${queuedTaskId}]`,
          },
        ],
      }),
    );

    const headers = {
      eventName: 'push',
      deliveryId: randomUUID(),
      signature:
        'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
    };

    const prismaService = prisma as unknown as PrismaService;

    const ingress = new GitHubWebhookIngressService(
      prismaService,
      config,
      new GitHubSecurityService(config),
    );

    const processor = new GitHubWebhookProcessingService(prismaService, config);

    const accept = () => ingress.accept(raw, headers);

    expect(await accept()).toBe('accepted');

    const delivery = await prisma.gitHubWebhookDelivery.findUniqueOrThrow({
      where: { githubDeliveryId: headers.deliveryId },
    });

    const input = {
      deliveryId: delivery.id,
      organizationId: organization.id,
    };

    const handler = {
      apply: vi.fn(async (tx: Prisma.TransactionClient) => {
        await tx.gitHubRepository.updateMany({
          where: {
            id: repository.id,
            organizationId: organization.id,
          },
          data: { isArchived: true },
        });
      }),
    };

    const read = () =>
      prisma.gitHubWebhookDelivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });

    const readRepository = () =>
      prisma.gitHubRepository.findUniqueOrThrow({
        where: { id: repository.id },
      });

    async function submitLifecycle(
      eventName: string,
      body: Record<string, unknown>,
      eventHandler = new GitHubLifecycleHandler(),
    ) {
      const payload = Buffer.from(
        JSON.stringify({
          ...body,
          installation: {
            id: Number(installation.githubInstallationId),
            app_id: Number(installation.githubAppId),
            account: {
              id: Number(installation.githubAccountId),
            },
          },
        }),
      );

      const deliveryId = randomUUID();

      expect(
        await ingress.accept(payload, {
          eventName,
          deliveryId,
          signature:
            'sha256=' +
            createHmac('sha256', secret).update(payload).digest('hex'),
        }),
      ).toBe('accepted');

      const stored = await prisma.gitHubWebhookDelivery.findUniqueOrThrow({
        where: { githubDeliveryId: deliveryId },
      });

      await processor.run(
        {
          deliveryId: stored.id,
          organizationId: organization.id,
        },
        eventHandler,
      );

      return prisma.gitHubWebhookDelivery.findUniqueOrThrow({
        where: { id: stored.id },
      });
    }

    async function linkProject() {
      const project = await prisma.project.create({
        data: {
          name: 'Synthetic Lifecycle Project',
          organizationId: organization.id,
          createdById: user.id,
        },
      });

      await prisma.gitHubProjectRepository.create({
        data: {
          organizationId: organization.id,
          projectId: project.id,
          repositoryId: repository.id,
          connectedByUserId: user.id,
        },
      });

      return project;
    }

    const readInstallation = () =>
      prisma.gitHubInstallation.findUniqueOrThrow({
        where: { id: installation.id },
      });

    const mappingCount = () =>
      prisma.gitHubProjectRepository.count({
        where: {
          organizationId: organization.id,
          repositoryId: repository.id,
        },
      });

    return {
      processor,
      input,
      handler,
      delivery,
      accept,
      read,
      readRepository,
      readInstallation,
      mappingCount,
      linkProject,
      submitLifecycle,
      installation,
      repository,
      queuedTaskId,
    };
  }

  it('commits domain effects and completion atomically', async () => {
    const f = await fixture();

    await f.processor.run(f.input, f.handler);

    expect((await f.read()).status).toBe('PROCESSED');
    expect((await f.readRepository()).isArchived).toBe(true);
    expect((await f.read()).processingToken).toBeNull();
    expect((await f.read()).lockedAt).toBeNull();
  });

  it('does not repeat successfully completed processing', async () => {
    const f = await fixture();

    await f.processor.run(f.input, f.handler);
    await f.processor.run(f.input, f.handler);

    expect(f.handler.apply).toHaveBeenCalledTimes(1);
    expect((await f.read()).attempts).toBe(1);
  });

  it('prevents concurrent processing of the same delivery', async () => {
    const f = await fixture();

    await Promise.allSettled([
      f.processor.run(f.input, f.handler),
      f.processor.run(f.input, f.handler),
    ]);

    expect(f.handler.apply).toHaveBeenCalledTimes(1);
    expect((await f.read()).status).toBe('PROCESSED');
  });

  it('prevents cross-tenant delivery processing', async () => {
    const f = await fixture();

    await f.processor.run(
      {
        ...f.input,
        organizationId: randomUUID(),
      },
      f.handler,
    );

    expect(f.handler.apply).not.toHaveBeenCalled();
    expect((await f.read()).status).toBe('PENDING');
  });

  it('dead-letters deliveries from an earlier connection generation', async () => {
    const f = await fixture();

    await prisma.gitHubInstallation.update({
      where: { id: f.installation.id },
      data: { connectionGeneration: { increment: 1 } },
    });

    await f.processor.run(f.input, f.handler);

    expect(f.handler.apply).not.toHaveBeenCalled();
    expect((await f.read()).status).toBe('DEAD_LETTER');
    expect((await f.read()).lastErrorCode).toBe('INSTALLATION_INACTIVE');
  });

  it('rolls back domain effects when processing fails', async () => {
    const f = await fixture();

    const apply = f.handler.apply.getMockImplementation()!;

    f.handler.apply.mockImplementationOnce(async (tx) => {
      await apply(tx);
      throw new Error('synthetic-sensitive-error');
    });

    await expect(f.processor.run(f.input, f.handler)).rejects.toThrow(
      'GitHub webhook processing failed',
    );

    expect((await f.read()).status).toBe('PENDING');
    expect((await f.read()).lastErrorCode).toBe('PROCESSING_FAILED');

    expect((await f.readRepository()).isArchived).toBe(false);

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: { nextAttemptAt: new Date(0) },
    });

    await f.processor.run(f.input, f.handler);

    expect((await f.read()).status).toBe('PROCESSED');
    expect((await f.read()).attempts).toBe(2);
    expect((await f.readRepository()).isArchived).toBe(true);
  });

  it('recovers a stale processing lease', async () => {
    const f = await fixture();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        attempts: 1,
        lockedAt: new Date(Date.now() - GITHUB_PROCESSING_LEASE_MS - 5000),
      },
    });

    await f.processor.run(f.input, f.handler);

    expect((await f.read()).status).toBe('PROCESSED');
    expect((await f.read()).attempts).toBe(2);
  });

  it('dead-letters exhausted processing attempts', async () => {
    const f = await fixture();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: { attempts: 4 },
    });

    f.handler.apply.mockRejectedValueOnce(
      new Error('synthetic-sensitive-error'),
    );

    await f.processor.run(f.input, f.handler);

    expect((await f.read()).status).toBe('DEAD_LETTER');
    expect((await f.read()).attempts).toBe(5);
    expect((await f.read()).terminalAt).not.toBeNull();
  });

  it('rejects payload digest tampering before domain effects', async () => {
    const f = await fixture();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: { payloadDigest: '0'.repeat(64) },
    });

    await f.processor.run(f.input, f.handler);

    expect(f.handler.apply).not.toHaveBeenCalled();
    expect((await f.read()).status).toBe('DEAD_LETTER');
    expect((await f.read()).lastErrorCode).toBe('INVALID_PAYLOAD');
  });

  function recoverySetup() {
    const queue = {
      recover: vi.fn().mockResolvedValue(true),
    };

    const recovery = new GitHubWebhookRecoveryService(
      prisma as unknown as PrismaService,
      config,
      queue as unknown as GitHubWebhookQueueService,
    );

    return { queue, recovery };
  }

  it('recovers an abandoned pending delivery', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        updatedAt: new Date(Date.now() - 120_000),
      },
    });

    await recovery.runOnce();

    expect(queue.recover).toHaveBeenCalledWith(f.input);
    expect((await f.read()).status).toBe('PENDING');
  });

  it('recovers a stale lease after a worker crash', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        lockedAt: new Date(Date.now() - 120_000),
        attempts: 2,
      },
    });

    await recovery.runOnce();

    expect(queue.recover).toHaveBeenCalledWith(f.input);
  });

  it('preserves an active processing lease', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        lockedAt: new Date(),
        attempts: 5,
      },
    });

    await recovery.runOnce();

    expect(queue.recover).not.toHaveBeenCalledWith(f.input);
    expect((await f.read()).status).toBe('PROCESSING');
  });

  it('dead-letters a crashed final processing attempt', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'PROCESSING',
        processingToken: randomUUID(),
        lockedAt: new Date(Date.now() - 120_000),
        attempts: 5,
      },
    });

    await recovery.runOnce();

    const stored = await f.read();

    expect(stored.status).toBe('DEAD_LETTER');
    expect(stored.processingToken).toBeNull();
    expect(stored.lastErrorCode).toBe('RECOVERY_LIMIT_REACHED');
    expect(queue.recover).not.toHaveBeenCalledWith(f.input);
  });

  it('bounds delivery recovery lifetime to 24 hours', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        receivedAt: new Date(Date.now() - 90_000_000),
      },
    });

    await recovery.runOnce();

    expect((await f.read()).status).toBe('DEAD_LETTER');
    expect(queue.recover).not.toHaveBeenCalledWith(f.input);
  });

  it('preserves delivery metadata while purging processed payloads', async () => {
    const f = await fixture();
    const { recovery } = recoverySetup();

    await f.processor.run(f.input, f.handler);

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        receivedAt: new Date(Date.now() - 8 * 86_400_000),
        terminalAt: new Date(Date.now() - 8 * 86_400_000),
      },
    });

    await recovery.runOnce();

    const stored = await f.read();

    expect(stored.status).toBe('PROCESSED');
    expect(stored.encryptedPayload).toBeNull();
    expect(stored.encryptionKeyId).toBeNull();
    expect(stored.payloadPurgedAt).not.toBeNull();
    expect(stored.payloadDigest).toBe(f.delivery.payloadDigest);
    expect(stored.githubDeliveryId).toBe(f.delivery.githubDeliveryId);
  });

  it('purges failed payloads after thirty days', async () => {
    const f = await fixture();
    const { recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'DEAD_LETTER',
        receivedAt: new Date(Date.now() - 31 * 86_400_000),
        terminalAt: new Date(Date.now() - 31 * 86_400_000),
      },
    });

    await recovery.runOnce();

    expect((await f.read()).encryptedPayload).toBeNull();
    expect((await f.read()).payloadPurgedAt).not.toBeNull();
  });

  it('retains recent failed payloads for investigation', async () => {
    const f = await fixture();
    const { recovery } = recoverySetup();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        status: 'DEAD_LETTER',
        terminalAt: new Date(),
      },
    });

    await recovery.runOnce();

    expect((await f.read()).encryptedPayload).not.toBeNull();
  });

  it.each(['deleted', 'suspend', 'new_permissions_accepted'])(
    'revokes installation access on %s',
    async (action) => {
      const f = await fixture();

      await f.linkProject();

      const result = await f.submitLifecycle('installation', { action });

      expect(result.status).toBe('PROCESSED');

      expect((await f.readInstallation()).status).toBe('DISCONNECTED');

      expect((await f.readRepository()).status).toBe('DISCONNECTED');

      expect(await f.mappingCount()).toBe(0);
    },
  );

  it('revokes only repositories belonging to the installation and tenant', async () => {
    const f = await fixture();
    const other = await fixture();

    await f.linkProject();
    await other.linkProject();

    const result = await f.submitLifecycle('installation_repositories', {
      action: 'removed',
      repository_selection: 'selected',
      repositories_added: [],
      repositories_removed: [
        { id: Number(f.repository.githubRepositoryId) },
        { id: Number(other.repository.githubRepositoryId) },
      ],
    });

    expect(result.status).toBe('PROCESSED');
    expect((await f.readRepository()).status).toBe('REMOVED');
    expect(await f.mappingCount()).toBe(0);

    expect((await f.readInstallation()).status).toBe('ACTIVE');

    expect((await other.readRepository()).status).toBe('ACTIVE');

    expect(await other.mappingCount()).toBe(1);
  });

  it('does not restore removed repositories automatically', async () => {
    const f = await fixture();

    await f.linkProject();

    await f.submitLifecycle('installation_repositories', {
      action: 'removed',
      repository_selection: 'selected',
      repositories_added: [],
      repositories_removed: [{ id: Number(f.repository.githubRepositoryId) }],
    });

    const result = await f.submitLifecycle('installation_repositories', {
      action: 'added',
      repository_selection: 'selected',
      repositories_added: [{ id: Number(f.repository.githubRepositoryId) }],
      repositories_removed: [],
    });

    expect(result.status).toBe('PROCESSED');
    expect((await f.readRepository()).status).toBe('REMOVED');
    expect(await f.mappingCount()).toBe(0);
  });

  it('revokes access when all repositories change to selected', async () => {
    const f = await fixture();

    await f.linkProject();

    await prisma.gitHubInstallation.update({
      where: { id: f.installation.id },
      data: { repositorySelection: 'ALL' },
    });

    const result = await f.submitLifecycle('installation_repositories', {
      action: 'removed',
      repository_selection: 'selected',
      repositories_added: [],
      repositories_removed: [],
    });

    expect(result.status).toBe('PROCESSED');

    expect((await f.readInstallation()).status).toBe('DISCONNECTED');

    expect(await f.mappingCount()).toBe(0);
  });

  it('fails closed when removed repository IDs are absent', async () => {
    const f = await fixture();

    await f.linkProject();

    await f.submitLifecycle('installation_repositories', {
      action: 'removed',
      repository_selection: 'selected',
      repositories_added: [],
      repositories_removed: [],
    });

    expect((await f.readInstallation()).status).toBe('DISCONNECTED');

    expect(await f.mappingCount()).toBe(0);
  });

  it('does not mark unimplemented contribution processing successful', async () => {
    const f = await fixture();

    await expect(
      f.processor.run(f.input, new GitHubLifecycleHandler()),
    ).rejects.toThrow('GitHub webhook processing failed');

    expect((await f.read()).status).toBe('PENDING');
    expect((await f.read()).terminalAt).toBeNull();
  });

  it('does not process expired deliveries through delayed queue jobs', async () => {
    const f = await fixture();

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        receivedAt: new Date(Date.now() - 90_000_000),
      },
    });

    await f.processor.run(f.input, f.handler);

    expect(f.handler.apply).not.toHaveBeenCalled();
    expect((await f.read()).status).toBe('DEAD_LETTER');
    expect((await f.read()).lastErrorCode).toBe('DELIVERY_EXPIRED');
  });

  it('purges expired payloads even with webhook ingestion disabled', async () => {
    const f = await fixture();
    const { queue, recovery } = recoverySetup();

    await f.processor.run(f.input, f.handler);

    await prisma.gitHubWebhookDelivery.update({
      where: { id: f.delivery.id },
      data: {
        receivedAt: new Date(Date.now() - 8 * 86_400_000),
        terminalAt: new Date(Date.now() - 8 * 86_400_000),
      },
    });

    values.GITHUB_WEBHOOK_ENABLED = 'false';

    try {
      await recovery.runOnce();

      expect((await f.read()).encryptedPayload).toBeNull();
      expect(queue.recover).not.toHaveBeenCalled();
    } finally {
      values.GITHUB_WEBHOOK_ENABLED = 'true';
    }
  });

  async function reconciliationSetup() {
    const f = await fixture();

    const remote: GitHubInstallationSnapshot = {
      id: f.installation.githubInstallationId,
      appId: f.installation.githubAppId,
      account: {
        id: f.installation.githubAccountId,
        login: 'synthetic-account',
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

    const github = {
      getAppInstallation: vi.fn().mockResolvedValue(remote),
      createInstallationToken: vi.fn().mockResolvedValue({
        token: 'synthetic-token',
        expiresAt: new Date(Date.now() + 3600000),
      }),
      listInstallationRepositories: vi
        .fn()
        .mockResolvedValue([{ id: f.repository.githubRepositoryId }]),
    };

    const security = {
      isEnabled: vi.fn().mockReturnValue(true),
      createAppJwt: vi.fn().mockReturnValue('synthetic-jwt'),
    };

    const reconciliationConfig = {
      get: (key: string) =>
        key === 'GITHUB_APP_ID' ? f.installation.githubAppId : values[key],
    } as unknown as ConfigService;

    const reconciliation = new GitHubReconciliationService(
      prisma as unknown as PrismaService,
      reconciliationConfig,
      security as unknown as GitHubSecurityService,
      github as unknown as GitHubApiClient,
    );

    const run = () =>
      reconciliation.reconcile(f.input.organizationId, f.installation.id);

    await f.linkProject();

    return { f, remote, github, security, run };
  }

  it('verifies active installations without changing mappings', async () => {
    const { f, run } = await reconciliationSetup();

    expect(await run()).toBe('verified');
    expect(await f.mappingCount()).toBe(1);
    expect((await f.readRepository()).status).toBe('ACTIVE');
  });

  it('coordinates reconciliation across concurrent worker replicas', async () => {
    const { github, remote, run } = await reconciliationSetup();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });

    github.getAppInstallation.mockImplementationOnce(async () => {
      await wait;
      return remote;
    });

    const first = run();
    await vi.waitFor(() => {
      expect(github.getAppInstallation).toHaveBeenCalledTimes(1);
    });
    const second = await run();
    release();

    expect(second).toBe('skipped');
    expect(await first).toBe('verified');
    expect(github.getAppInstallation).toHaveBeenCalledTimes(1);
  });

  it('revokes access when the installation is inaccessible', async () => {
    const { f, github, run } = await reconciliationSetup();

    github.getAppInstallation.mockRejectedValueOnce(
      new GitHubApiError('REJECTED', undefined, 404),
    );

    expect(await run()).toBe('revoked');
    expect((await f.readInstallation()).status).toBe('DISCONNECTED');
    expect(await f.mappingCount()).toBe(0);
  });

  it('revokes suspended installations without minting tokens', async () => {
    const { f, remote, github, run } = await reconciliationSetup();

    github.getAppInstallation.mockResolvedValueOnce({
      ...remote,
      suspendedAt: new Date().toISOString(),
    });

    expect(await run()).toBe('revoked');
    expect(await f.mappingCount()).toBe(0);
    expect(github.createInstallationToken).not.toHaveBeenCalled();
  });

  it('revokes installations with changed permissions', async () => {
    const { f, remote, github, run } = await reconciliationSetup();

    github.getAppInstallation.mockResolvedValueOnce({
      ...remote,
      permissions: {
        ...remote.permissions,
        contents: 'write',
      },
    });

    expect(await run()).toBe('revoked');
    expect(await f.mappingCount()).toBe(0);
  });

  it('removes lost repository access without affecting other tenants', async () => {
    const { f, github, run } = await reconciliationSetup();

    const other = await fixture();

    await other.linkProject();

    github.listInstallationRepositories.mockResolvedValueOnce([]);

    expect(await run()).toBe('verified');
    expect((await f.readRepository()).status).toBe('REMOVED');
    expect(await f.mappingCount()).toBe(0);

    expect((await other.readRepository()).status).toBe('ACTIVE');
    expect(await other.mappingCount()).toBe(1);
  });

  it('removes archived repositories during reconciliation', async () => {
    const { f, github, run } = await reconciliationSetup();

    github.listInstallationRepositories.mockResolvedValueOnce([
      {
        id: f.repository.githubRepositoryId,
        ownerLogin: 'synthetic-account',
        name: 'synthetic-repository',
        defaultBranch: 'main',
        isPrivate: true,
        isArchived: true,
      },
    ]);

    expect(await run()).toBe('verified');
    expect((await f.readRepository()).status).toBe('REMOVED');
    expect(await f.mappingCount()).toBe(0);
  });

  it('never grants access to newly discovered repositories', async () => {
    const { f, github, run } = await reconciliationSetup();

    github.listInstallationRepositories.mockResolvedValueOnce([
      { id: f.repository.githubRepositoryId },
      { id: '999999999999' },
    ]);

    expect(await run()).toBe('verified');

    expect(
      await prisma.gitHubRepository.count({
        where: { githubRepositoryId: '999999999999' },
      }),
    ).toBe(0);
  });

  it.each([401, 403, 500, 503])(
    'does not refresh verification on provider HTTP %s',
    async (status) => {
      const { f, github, run } = await reconciliationSetup();

      const before = await f.readInstallation();

      github.getAppInstallation.mockRejectedValueOnce(
        new GitHubApiError('REJECTED', undefined, status),
      );

      expect(await run()).toBe('unavailable');

      const after = await f.readInstallation();

      expect(after.lastVerifiedAt).toEqual(before.lastVerifiedAt);

      expect(after.status).toBe('ACTIVE');
      expect(await f.mappingCount()).toBe(1);
    },
  );

  it('propagates rate limits without changing access', async () => {
    const { f, github, run } = await reconciliationSetup();

    github.getAppInstallation.mockRejectedValueOnce(
      new GitHubApiError('RATE_LIMITED', 120),
    );

    await expect(run()).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 120,
    });

    expect(await f.mappingCount()).toBe(1);
  });

  it('rejects reconciliation results after concurrent reconnection', async () => {
    const { f, github, run } = await reconciliationSetup();

    github.getAppInstallation.mockImplementationOnce(async () => {
      await prisma.gitHubInstallation.update({
        where: { id: f.installation.id },
        data: {
          updatedAt: new Date(Date.now() + 5000),
          lastVerifiedAt: new Date(),
        },
      });

      throw new GitHubApiError('REJECTED', undefined, 404);
    });

    expect(await run()).toBe('stale');
    expect((await f.readInstallation()).status).toBe('ACTIVE');
    expect(await f.mappingCount()).toBe(1);
  });

  it('does not call GitHub when integration is disabled', async () => {
    const { security, github, run } = await reconciliationSetup();

    security.isEnabled.mockReturnValue(false);

    expect(await run()).toBe('skipped');
    expect(github.getAppInstallation).not.toHaveBeenCalled();
  });

  async function contributionSetup() {
    const f = await fixture();
    const project = await f.linkProject();

    const task = await prisma.task.create({
      data: {
        title: 'Synthetic contribution task',
        organizationId: project.organizationId,
        projectId: project.id,
        createdById: project.createdById,
      },
    });

    const handler = new GitHubContributionHandler(new GitHubLifecycleHandler());

    const push = (message: string, ref = 'refs/heads/main') =>
      f.submitLifecycle(
        'push',
        {
          repository: {
            id: Number(f.repository.githubRepositoryId),
          },
          ref,
          before: '0'.repeat(40),
          after: 'a'.repeat(40),
          deleted: false,
          commits: [
            {
              id: 'a'.repeat(40),
              timestamp: '2026-12-08T12:00:00Z',
              message,
            },
          ],
        },
        handler,
      );

    const pr = (
      state: 'open' | 'closed',
      merged: boolean,
      updatedAt: string,
      title: string,
    ) =>
      f.submitLifecycle(
        'pull_request',
        {
          action: state === 'closed' ? 'closed' : 'opened',
          number: 42,
          repository: {
            id: Number(f.repository.githubRepositoryId),
          },
          pull_request: {
            number: 42,
            state,
            merged,
            draft: false,
            updated_at: updatedAt,
            title,
            body: null,
            base: {
              repo: {
                id: Number(f.repository.githubRepositoryId),
              },
            },
          },
        },
        handler,
      );

    const contributions = () =>
      prisma.gitHubContribution.findMany({
        where: {
          organizationId: task.organizationId,
          repositoryId: f.repository.id,
        },
        include: { tasks: true },
      });

    return { f, project, task, push, pr, contributions };
  }

  it('does not apply an old queued delivery to a newer project mapping', async () => {
    const f = await fixture();
    const project = await f.linkProject();

    await prisma.task.create({
      data: {
        id: f.queuedTaskId,
        title: 'Synthetic delayed-delivery task',
        organizationId: project.organizationId,
        projectId: project.id,
        createdById: project.createdById,
      },
    });

    await f.processor.run(
      f.input,
      new GitHubContributionHandler(new GitHubLifecycleHandler()),
    );

    expect(
      await prisma.gitHubTaskContribution.count({
        where: { taskId: f.queuedTaskId },
      }),
    ).toBe(0);
  });

  it('records commits and explicit task associations', async () => {
    const x = await contributionSetup();

    await x.push('Implement feature [task:' + x.task.id + ']');

    const rows = await x.contributions();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe('COMMIT');
    expect(rows[0]!.tasks).toHaveLength(1);
    expect(rows[0]!.tasks[0]!.taskId).toBe(x.task.id);

    const task = await prisma.task.findUniqueOrThrow({
      where: { id: x.task.id },
    });

    expect(task.status).toBe('TODO');
  });

  it('deduplicates commits pushed to multiple branches', async () => {
    const x = await contributionSetup();
    const message = '[task:' + x.task.id + ']';

    await x.push(message);
    await x.push(message, 'refs/heads/feature');

    const rows = await x.contributions();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.tasks).toHaveLength(1);
  });

  it('does not associate tasks from another tenant', async () => {
    const x = await contributionSetup();
    const other = await contributionSetup();

    await x.push('[task:' + other.task.id + ']');

    const rows = await x.contributions();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.tasks).toHaveLength(0);
  });

  it('ignores deleted tasks', async () => {
    const x = await contributionSetup();

    await prisma.task.update({
      where: { id: x.task.id },
      data: { deletedAt: new Date() },
    });

    await x.push('[task:' + x.task.id + ']');

    expect((await x.contributions())[0]!.tasks).toHaveLength(0);
  });

  it('tracks pull request merge without completing the task', async () => {
    const x = await contributionSetup();
    const title = '[task:' + x.task.id + ']';

    await x.pr('open', false, '2026-12-08T12:00:00Z', title);
    await x.pr('closed', true, '2026-12-08T12:05:00Z', title);

    const rows = await x.contributions();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.state).toBe('MERGED');
    expect(rows[0]!.tasks).toHaveLength(1);

    expect(
      (
        await prisma.task.findUniqueOrThrow({
          where: { id: x.task.id },
        })
      ).status,
    ).toBe('TODO');
  });

  it('does not regress PR state on delayed events', async () => {
    const x = await contributionSetup();
    const title = '[task:' + x.task.id + ']';

    await x.pr('closed', true, '2026-12-08T12:05:00Z', title);
    await x.pr('open', false, '2026-12-08T12:00:00Z', title);

    expect((await x.contributions())[0]!.state).toBe('MERGED');
  });

  it('removes task associations when repository access is revoked', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await x.f.submitLifecycle('installation', {
      action: 'deleted',
    });

    const rows = await x.contributions();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.tasks).toHaveLength(0);
  });

  it('rejects direct cross-tenant task associations at database level', async () => {
    const x = await contributionSetup();
    const other = await contributionSetup();

    await x.push('Synthetic commit');

    const row = (await x.contributions())[0]!;

    await expect(
      prisma.gitHubTaskContribution.create({
        data: {
          organizationId: x.task.organizationId,
          projectId: x.project.id,
          repositoryId: x.f.repository.id,
          contributionId: row.id,
          taskId: other.task.id,
        },
      }),
    ).rejects.toThrow();
  });

  it('recognizes a merge with the same provider timestamp', async () => {
    const x = await contributionSetup();
    const title = '[task:' + x.task.id + ']';
    const timestamp = '2026-12-08T12:00:00Z';

    await x.pr('open', false, timestamp, title);
    await x.pr('closed', true, timestamp, title);

    expect((await x.contributions())[0]!.state).toBe('MERGED');
  });

  it('does not overwrite PR links on ambiguous equal timestamps', async () => {
    const x = await contributionSetup();
    const timestamp = '2026-12-08T12:00:00Z';

    await x.pr('open', false, timestamp, 'Original');
    await x.pr('open', false, timestamp, '[task:' + x.task.id + ']');

    expect((await x.contributions())[0]!.tasks).toHaveLength(0);
  });

  function analyticsService() {
    return new GitHubContributionAnalyticsService(
      prisma as unknown as PrismaService,
    );
  }

  it('returns deduplicated commit and PR counts per task', async () => {
    const x = await contributionSetup();
    const title = '[task:' + x.task.id + ']';

    await x.push(title);
    await x.push(title, 'refs/heads/feature');

    await x.pr('open', false, '2026-12-08T12:00:00Z', title);

    await x.pr('closed', true, '2026-12-08T12:05:00Z', title);

    const result = await analyticsService().summarizeProject(
      x.task.organizationId,
      x.project.id,
    );

    expect(result.items).toEqual([
      {
        taskId: x.task.id,
        commits: 1,
        openPullRequests: 0,
        draftPullRequests: 0,
        closedPullRequests: 0,
        mergedPullRequests: 1,
      },
    ]);

    expect(result.hasMore).toBe(false);
  });

  it('excludes other tenant projects from contribution analytics', async () => {
    const x = await contributionSetup();
    const other = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    const result = await analyticsService().summarizeProject(
      other.task.organizationId,
      x.project.id,
    );

    expect(result.items).toEqual([]);
  });

  it.each(['PENDING', 'DEAD_LETTER'] as const)(
    'hides analytics during unresolved lifecycle status %s',
    async (status) => {
      const x = await contributionSetup();

      await x.push('[task:' + x.task.id + ']');

      await prisma.gitHubWebhookDelivery.create({
        data: {
          id: randomUUID(),
          organizationId: x.project.organizationId,
          installationId: x.f.installation.id,
          connectionGeneration: x.f.installation.connectionGeneration,
          githubDeliveryId: randomUUID(),
          eventName: 'installation_repositories',
          payloadDigest: '9'.repeat(64),
          encryptedPayload: Buffer.alloc(64),
          encryptionKeyId: 'v1',
          status,
          terminalAt: status === 'DEAD_LETTER' ? new Date() : null,
        },
      });

      const result = await analyticsApi().summarizeProject(
        x.project.createdById,
        x.project.organizationId,
        x.project.id,
      );

      expect(result.availability).toBe('UNAVAILABLE');
      expect(result.verifiedRepositories).toBe(0);
      expect(result.items[0]!.commits).toBe(0);
    },
  );

  it('excludes stale installation evidence from analytics', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await prisma.gitHubInstallation.update({
      where: { id: x.f.installation.id },
      data: {
        lastVerifiedAt: new Date(Date.now() - 31 * 60_000),
      },
    });

    const result = await analyticsService().summarizeProject(
      x.task.organizationId,
      x.project.id,
    );

    expect(result.items[0]!.commits).toBe(0);
  });

  it('excludes revoked repository evidence from analytics', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await x.f.submitLifecycle('installation', {
      action: 'deleted',
    });

    const result = await analyticsService().summarizeProject(
      x.task.organizationId,
      x.project.id,
    );

    expect(result.items[0]!.commits).toBe(0);
  });

  it('excludes soft-deleted tasks from analytics', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await prisma.task.update({
      where: { id: x.task.id },
      data: { deletedAt: new Date() },
    });

    const result = await analyticsService().summarizeProject(
      x.task.organizationId,
      x.project.id,
    );

    expect(result.items).toEqual([]);
  });

  function analyticsApi() {
    return new GitHubAnalyticsApiService(
      prisma as unknown as PrismaService,
      config,
      analyticsService(),
    );
  }

  it('allows authorized admins to view project contribution analytics', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    const result = await analyticsApi().summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
    );

    expect(result.availability).toBe('AVAILABLE');
    expect(result.linkedRepositories).toBe(1);
    expect(result.verifiedRepositories).toBe(1);
    expect(result.items[0]!.commits).toBe(1);
  });

  it('rejects authenticated users from another tenant', async () => {
    const x = await contributionSetup();
    const other = await contributionSetup();

    await expect(
      analyticsApi().summarizeProject(
        other.project.createdById,
        x.project.organizationId,
        x.project.id,
      ),
    ).rejects.toThrow('Insufficient permission');
  });

  it('rejects organization members accessing another tenant project', async () => {
    const x = await contributionSetup();
    const other = await contributionSetup();

    await expect(
      analyticsApi().summarizeProject(
        x.project.createdById,
        x.project.organizationId,
        other.project.id,
      ),
    ).rejects.toThrow('Insufficient permission');
  });

  it.each(['MANAGER', 'EMPLOYEE'] as const)(
    'rejects unauthorized project-wide analytics for %s',
    async (role) => {
      const x = await contributionSetup();

      await prisma.organizationMember.updateMany({
        where: {
          organizationId: x.project.organizationId,
          userId: x.project.createdById,
        },
        data: { role },
      });

      await expect(
        analyticsApi().summarizeProject(
          x.project.createdById,
          x.project.organizationId,
          x.project.id,
        ),
      ).rejects.toThrow('Insufficient permission');
    },
  );

  it('allows assigned managers to view GitHub analytics', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await prisma.organizationMember.updateMany({
      where: {
        organizationId: x.project.organizationId,
        userId: x.project.createdById,
      },
      data: { role: 'MANAGER' },
    });

    await prisma.projectMember.create({
      data: {
        organizationId: x.project.organizationId,
        projectId: x.project.id,
        userId: x.project.createdById,
      },
    });

    const api = analyticsApi();

    const result = await api.summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
    );

    expect(result.availability).toBe('AVAILABLE');
    expect(result.items[0]!.commits).toBe(1);

    await prisma.projectMember.deleteMany({
      where: {
        organizationId: x.project.organizationId,
        projectId: x.project.id,
        userId: x.project.createdById,
      },
    });

    await expect(
      api.summarizeProject(
        x.project.createdById,
        x.project.organizationId,
        x.project.id,
      ),
    ).rejects.toThrow('Insufficient permission');
  });

  it('distinguishes stale verification from zero activity', async () => {
    const x = await contributionSetup();

    await x.push('[task:' + x.task.id + ']');

    await prisma.gitHubInstallation.update({
      where: { id: x.f.installation.id },
      data: {
        lastVerifiedAt: new Date(Date.now() - 31 * 60_000),
      },
    });

    const result = await analyticsApi().summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
    );

    expect(result.availability).toBe('UNAVAILABLE');
    expect(result.linkedRepositories).toBe(1);
    expect(result.verifiedRepositories).toBe(0);
    expect(result.items[0]!.commits).toBe(0);
  });

  it('reports unlinked repositories separately', async () => {
    const x = await contributionSetup();

    await x.f.submitLifecycle('installation', {
      action: 'deleted',
    });

    const result = await analyticsApi().summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
    );

    expect(result.availability).toBe('NOT_LINKED');
    expect(result.linkedRepositories).toBe(0);
  });

  it('does not expose analytics when webhook processing is disabled', async () => {
    const x = await contributionSetup();

    values.GITHUB_WEBHOOK_ENABLED = 'false';

    try {
      const result = await analyticsApi().summarizeProject(
        x.project.createdById,
        x.project.organizationId,
        x.project.id,
      );

      expect(result.availability).toBe('DISABLED');
      expect(result.items).toEqual([]);
    } finally {
      values.GITHUB_WEBHOOK_ENABLED = 'true';
    }
  });

  it('rejects invalid pagination cursors', async () => {
    const x = await contributionSetup();

    await expect(
      analyticsApi().summarizeProject(
        x.project.createdById,
        x.project.organizationId,
        x.project.id,
        'invalid-cursor',
      ),
    ).rejects.toThrow('Invalid GitHub analytics arguments');
  });

  it('paginates task analytics without duplicates', async () => {
    const x = await contributionSetup();

    await prisma.task.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        title: 'Synthetic pagination task ' + index,
        organizationId: x.project.organizationId,
        projectId: x.project.id,
        createdById: x.project.createdById,
      })),
    });

    const api = analyticsApi();

    const first = await api.summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
    );

    expect(first.items).toHaveLength(100);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    const second = await api.summarizeProject(
      x.project.createdById,
      x.project.organizationId,
      x.project.id,
      first.nextCursor,
    );

    expect(second.items).toHaveLength(2);
    expect(second.hasMore).toBe(false);

    expect(
      new Set([
        ...first.items.map((row) => row.taskId),
        ...second.items.map((row) => row.taskId),
      ]).size,
    ).toBe(102);
  });

  it('deduplicates repeated ingress against real PostgreSQL', async () => {
    const f = await fixture();

    const results = await Promise.all([f.accept(), f.accept(), f.accept()]);

    expect(results).toEqual(['accepted', 'accepted', 'accepted']);

    expect(
      await prisma.gitHubWebhookDelivery.count({
        where: {
          githubDeliveryId: f.delivery.githubDeliveryId,
        },
      }),
    ).toBe(1);

    expect(
      await prisma.outboxEvent.count({
        where: {
          eventType: 'GITHUB_WEBHOOK_RECEIVED',
          payload: {
            path: ['deliveryId'],
            equals: f.delivery.id,
          },
        },
      }),
    ).toBe(1);
  });
});
