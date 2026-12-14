import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { GitHubSecurityService } from './github-security.service.js';
import { parseGitHubId, quoteGitHubIdNumbers } from './github-api.client.js';
import {
  GITHUB_WEBHOOK_EVENT,
  MAX_WEBHOOK_BYTES,
  parseGitHubWebhookKeyring,
  sealGitHubWebhook,
} from './github-webhook-keyring.js';

type IngressResult =
  'disabled' | 'invalid' | 'unauthorized' | 'ignored' | 'accepted' | 'conflict';

interface WebhookHeaders {
  signature: unknown;
  deliveryId: unknown;
  eventName: unknown;
}

const DELIVERY_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SUPPORTED_EVENTS = new Set([
  'push',
  'pull_request',
  'installation',
  'installation_repositories',
]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseInstallationId(raw: Buffer, eventName: string): string {
  const payload: unknown = JSON.parse(
    quoteGitHubIdNumbers(raw.toString('utf8')),
  );

  if (!record(payload) || !record(payload.installation)) {
    throw new Error('Invalid GitHub webhook');
  }

  const installationId = parseGitHubId(payload.installation.id);

  if (eventName === 'push' || eventName === 'pull_request') {
    if (!record(payload.repository)) {
      throw new Error('Invalid GitHub webhook repository');
    }

    parseGitHubId(payload.repository.id);
  }

  if (
    eventName === 'push' &&
    (typeof payload.ref !== 'string' ||
      typeof payload.before !== 'string' ||
      typeof payload.after !== 'string' ||
      record(payload.pull_request))
  ) {
    throw new Error('Invalid GitHub push event');
  }

  if (
    eventName === 'pull_request' &&
    (!record(payload.pull_request) || typeof payload.action !== 'string')
  ) {
    throw new Error('Invalid GitHub pull request event');
  }

  if (
    eventName === 'installation' &&
    (typeof payload.action !== 'string' ||
      payload.repositories_added !== undefined ||
      payload.repositories_removed !== undefined ||
      payload.repository !== undefined)
  ) {
    throw new Error('Invalid GitHub installation event');
  }

  if (
    eventName === 'installation_repositories' &&
    (typeof payload.action !== 'string' ||
      !Array.isArray(payload.repositories_added) ||
      !Array.isArray(payload.repositories_removed) ||
      payload.repository !== undefined)
  ) {
    throw new Error('Invalid GitHub repository event');
  }

  return installationId;
}

@Injectable()
export class GitHubWebhookIngressService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: GitHubSecurityService,
  ) {}

  async accept(raw: unknown, headers: WebhookHeaders): Promise<IngressResult> {
    if (
      !this.security.isEnabled() ||
      this.config.get<string>('GITHUB_WEBHOOK_ENABLED') !== 'true'
    ) {
      return 'disabled';
    }

    if (
      typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw) ||
      raw.byteLength < 1 ||
      raw.byteLength > MAX_WEBHOOK_BYTES
    ) {
      return 'invalid';
    }

    // Authenticate the original bytes before parsing JSON.
    if (!this.security.verifyWebhook(raw, headers.signature)) {
      return 'unauthorized';
    }

    const { deliveryId, eventName } = headers;

    if (
      typeof deliveryId !== 'string' ||
      !DELIVERY_ID_PATTERN.test(deliveryId) ||
      typeof eventName !== 'string' ||
      !/^[a-z_]{1,64}$/.test(eventName)
    ) {
      return 'invalid';
    }

    if (!SUPPORTED_EVENTS.has(eventName)) {
      return 'ignored';
    }

    let githubInstallationId: string;
    let invalidatesConnection = false;

    try {
      githubInstallationId = parseInstallationId(raw, eventName);

      if (
        eventName === 'installation' ||
        eventName === 'installation_repositories'
      ) {
        const payload: unknown = JSON.parse(
          quoteGitHubIdNumbers(raw.toString('utf8')),
        );

        invalidatesConnection =
          record(payload) &&
          (
            eventName === 'installation_repositories' ||
            payload.action === 'deleted' ||
            payload.action === 'suspend' ||
            payload.action === 'new_permissions_accepted'
          );
      }
    } catch {
      return 'invalid';
    }

    const ring = parseGitHubWebhookKeyring(
      this.config.get('GITHUB_WEBHOOK_ACTIVE_KEY_ID'),
      this.config.get('GITHUB_WEBHOOK_ENCRYPTION_KEYS'),
    );

    const payloadDigest = createHash('sha256').update(raw).digest('hex');

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Use the same installation lock as OAuth persistence,
        // including when no installation row exists yet.
        if (invalidatesConnection) {
          await tx.$queryRaw`
            SELECT 1 AS locked
            FROM pg_advisory_xact_lock(
              hashtextextended(${githubInstallationId}, 0)
            )
          `;
        }

        const invalidatePendingAttempts = async () => {
          if (!invalidatesConnection) return;

          await tx.gitHubConnectionAttempt.updateMany({
            where: {
              candidateInstallationId: githubInstallationId,
              consumedAt: null,
            },
            data: { consumedAt: new Date() },
          });
        };

        const installations = await tx.$queryRaw<
          {
            id: string;
            organizationId: string;
            status: string;
            connectionGeneration: number;
          }[]
        >`
          SELECT id, "organizationId", status, "connectionGeneration"
          FROM "GitHubInstallation"
          WHERE "githubInstallationId" = ${githubInstallationId}
          FOR UPDATE
        `;

        const installation = installations[0];

        if (!installation || installation.status !== 'ACTIVE') {
          await invalidatePendingAttempts();
          return 'ignored';
        }

        const { organizationId } = installation;

        const encrypted = sealGitHubWebhook(raw, ring, {
          organizationId,
          deliveryId,
          eventName,
        });

        const id = randomUUID();

        const result = await tx.gitHubWebhookDelivery.createMany({
          data: [
            {
              id,
              organizationId,
              installationId: installation.id,
              connectionGeneration: installation.connectionGeneration,
              githubDeliveryId: deliveryId,
              eventName,
              payloadDigest,
              encryptedPayload: Uint8Array.from(encrypted.bytes),
              encryptionKeyId: encrypted.keyId,
            },
          ],
          skipDuplicates: true,
        });

        if (result.count === 0) {
          const existing = await tx.gitHubWebhookDelivery.findUnique({
            where: { githubDeliveryId: deliveryId },
          });

          if (existing) {
            return existing.organizationId === organizationId &&
              existing.installationId === installation.id &&
              existing.payloadDigest === payloadDigest &&
              existing.eventName === eventName
              ? 'accepted'
              : 'conflict';
          }

          const duplicate = await tx.gitHubWebhookDelivery.findFirst({
            where: {
              organizationId,
              installationId: installation.id,
              payloadDigest,
            },
          });

          return duplicate?.eventName === eventName ? 'accepted' : 'conflict';
        }

        // Invalidate stale OAuth proofs atomically with a new delivery.
        await invalidatePendingAttempts();

        if (invalidatesConnection) {
          await tx.gitHubInstallation.updateMany({
            where: {
              id: installation.id,
              organizationId,
            },
            data: {
              updatedAt: new Date(),
            },
          });
        }

        // Commit delivery and outbox entry together.
        // Redis receives identifiers only, never raw payloads.
        await tx.outboxEvent.create({
          data: {
            eventType: GITHUB_WEBHOOK_EVENT,
            payload: {
              deliveryId: id,
              organizationId,
            },
          },
        });

        return 'accepted';
      });
    } catch {
      throw new Error('GitHub webhook persistence failed');
    } finally {
      for (const key of ring.keys.values()) key.fill(0);
    }
  }
}
