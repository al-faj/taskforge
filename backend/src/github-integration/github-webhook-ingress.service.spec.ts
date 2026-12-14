import { createHmac, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubSecurityService } from './github-security.service.js';
import { GitHubWebhookIngressService } from './github-webhook-ingress.service.js';

describe('GitHub webhook ingress', () => {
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

  const raw = Buffer.from(JSON.stringify({
    installation: { id: 1001 },
    repository: { id: 2001 },
    ref: 'refs/heads/main',
    before: 'a'.repeat(40),
    after: 'b'.repeat(40),
  }));

  const signature = 'sha256=' + createHmac('sha256', secret)
    .update(raw)
    .digest('hex');

  const headers = {
    signature,
    deliveryId: '12345678-1234-4321-8123-123456789abc',
    eventName: 'push',
  };

  const tx = {
    $queryRaw: vi.fn(),
    gitHubWebhookDelivery: {
      createMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    outboxEvent: {
      create: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const service = new GitHubWebhookIngressService(
    prisma as unknown as PrismaService,
    config,
    new GitHubSecurityService(config),
  );

  beforeEach(() => {
    vi.resetAllMocks();

    values.GITHUB_WEBHOOK_ENABLED = 'true';

    prisma.$transaction.mockImplementation(
      (callback: (transaction: typeof tx) => unknown) =>
        callback(tx),
    );

    tx.$queryRaw.mockResolvedValue([{
      id: 'installation-a',
      organizationId: 'tenant-a',
      status: 'ACTIVE',
    }]);

    tx.gitHubWebhookDelivery.createMany.mockResolvedValue({
      count: 1,
    });
  });

  it('does not process webhooks when disabled', async () => {
    values.GITHUB_WEBHOOK_ENABLED = 'false';

    expect(await service.accept(raw, headers)).toBe('disabled');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid signatures before database access', async () => {
    expect(await service.accept(raw, {
      ...headers,
      signature: 'sha256=' + '0'.repeat(64),
    })).toBe('unauthorized');

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects parsed objects instead of raw bytes', async () => {
    expect(await service.accept({}, headers)).toBe('invalid');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['raw text', [1, 2], { length: 2 }, new Uint8Array([1, 2]), null].map(input => ({ input })))('rejects non-Buffer webhook input before database access', async ({ input }) => {
    expect(await service.accept(input, headers)).toBe('invalid');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid delivery identifiers', async () => {
    expect(await service.accept(raw, {
      ...headers,
      deliveryId: 'invalid',
    })).toBe('invalid');

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects mismatched supported event types', async () => {
    expect(await service.accept(raw, {
      ...headers,
      eventName: 'pull_request',
    })).toBe('invalid');

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('ignores unsupported signed events', async () => {
    expect(await service.accept(raw, {
      ...headers,
      eventName: 'issues',
    })).toBe('ignored');

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('ignores unknown installations', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    expect(await service.accept(raw, headers)).toBe('ignored');

    expect(tx.gitHubWebhookDelivery.createMany)
      .not.toHaveBeenCalled();
  });

  it('ignores disconnected installations', async () => {
    tx.$queryRaw.mockResolvedValue([{
      id: 'installation-a',
      organizationId: 'tenant-a',
      status: 'DISCONNECTED',
    }]);

    expect(await service.accept(raw, headers)).toBe('ignored');

    expect(tx.gitHubWebhookDelivery.createMany)
      .not.toHaveBeenCalled();
  });

  it('stores encrypted delivery with an identifier-only outbox event', async () => {
    expect(await service.accept(raw, headers)).toBe('accepted');

    expect(tx.gitHubWebhookDelivery.createMany)
      .toHaveBeenCalledWith({
        data: [expect.objectContaining({
          organizationId: 'tenant-a',
          installationId: 'installation-a',
          githubDeliveryId: headers.deliveryId,
          encryptedPayload: expect.any(Uint8Array),
          encryptionKeyId: 'v1',
        })],
        skipDuplicates: true,
      });

    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        eventType: 'GITHUB_WEBHOOK_RECEIVED',
        payload: {
          deliveryId: expect.any(String),
          organizationId: 'tenant-a',
        },
      },
    });
  });

  it('does not publish duplicate payloads twice', async () => {
    tx.gitHubWebhookDelivery.createMany.mockResolvedValue({
      count: 0,
    });

    tx.gitHubWebhookDelivery.findUnique.mockResolvedValue(null);

    tx.gitHubWebhookDelivery.findFirst.mockResolvedValue({
      eventName: 'push',
    });

    expect(await service.accept(raw, headers)).toBe('accepted');

    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('rejects delivery identifiers claimed by another tenant', async () => {
    tx.gitHubWebhookDelivery.createMany.mockResolvedValue({
      count: 0,
    });

    tx.gitHubWebhookDelivery.findUnique.mockResolvedValue({
      organizationId: 'tenant-b',
    });

    expect(await service.accept(raw, headers)).toBe('conflict');

    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('sanitizes persistence failures', async () => {
    tx.outboxEvent.create.mockRejectedValue(
      new Error('synthetic-sensitive-database-error'),
    );

    await expect(service.accept(raw, headers))
      .rejects.toThrow('GitHub webhook persistence failed');
  });
});
