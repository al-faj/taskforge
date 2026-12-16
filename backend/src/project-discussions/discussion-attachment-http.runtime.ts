import { Redis } from 'ioredis';
import { createRedisConfig } from '../config/redis.config.js';
import { withStartupTimeout } from '../common/startup-timeout.js';
import { DiscussionAttachmentAdmission } from './discussion-attachment-admission.js';
import { Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client } from '@aws-sdk/client-s3';
import { isAbsolute } from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { DiscussionAttachmentStorage } from './discussion-attachment-storage.js';
import { DiscussionAttachmentStage } from './discussion-attachment-stage.js';
import { DiscussionAttachmentReader } from './discussion-attachment-lifecycle.js';
import { scanDiscussionAttachment } from './discussion-attachment-scanner.js';

import { DiscussionAttachmentMetadataReader } from './discussion-attachment-metadata.js';
import { DiscussionAttachmentCleanup } from './discussion-attachment-cleanup.js';

export type AttachmentHttpServices = { stage: DiscussionAttachmentStage; reader: DiscussionAttachmentReader; metadata: DiscussionAttachmentMetadataReader; admission: DiscussionAttachmentAdmission };

@Injectable()
export class DiscussionAttachmentHttpRuntime implements OnModuleDestroy, OnModuleInit {
  private client?: S3Client;
  private redis?: Redis;
  private services?: AttachmentHttpServices;
  private cleanup?: DiscussionAttachmentCleanup;
  private timer?: ReturnType<typeof setInterval>;
  private cleanupRun?: Promise<number>;

  constructor(config: ConfigService, prisma: PrismaService) {
    // Temporary development-only gate: do not enable until cleanup, shared quotas,
    // deployment configuration and integration verification have been completed.
    if (config.get<string>('DISCUSSION_ATTACHMENTS_ENABLED') !== 'true') return;
    const invalid = () => new Error('Invalid or unavailable discussion attachment configuration');
    if (config.get<string>('NODE_ENV') !== 'development') throw invalid();
    const bucket = config.get<string>('ATTACHMENT_S3_BUCKET');
    const region = config.get<string>('ATTACHMENT_S3_REGION');
    const endpoint = config.get<string>('ATTACHMENT_S3_ENDPOINT');
    const accessKeyId = config.get<string>('ATTACHMENT_S3_ACCESS_KEY_ID');
    const secretAccessKey = config.get<string>('ATTACHMENT_S3_SECRET_ACCESS_KEY');
    const sessionToken = config.get<string>('ATTACHMENT_S3_SESSION_TOKEN');
    const socketPath = config.get<string>('ATTACHMENT_CLAMD_SOCKET');
    if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(bucket) ||
        !region || !/^[a-z0-9-]{1,64}$/u.test(region) || !accessKeyId || !secretAccessKey ||
        !socketPath || !isAbsolute(socketPath) || socketPath.includes('\0')) throw invalid();
    if (endpoint) {
      let url: URL;
      try { url = new URL(endpoint); } catch { throw invalid(); }
      if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
          (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) throw invalid();
    }
    this.redis = new Redis({
      ...createRedisConfig(config),
      lazyConnect: true,
      connectTimeout: 1000,
      commandTimeout: 1000,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      // The server may already have applied an admission command whose reply was lost.
      autoResendUnfulfilledCommands: false,
      retryStrategy: times => Math.min(times * 500, 2000),
    });
    // Do not log connection credentials or raw provider errors.
    this.redis.on('error', () => undefined);

    this.client = new S3Client({ region, ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
      credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }, maxAttempts: 1 });
    const storage = new DiscussionAttachmentStorage(this.client, bucket);
    this.services = { stage: new DiscussionAttachmentStage(prisma, storage, bytes => scanDiscussionAttachment(bytes, socketPath)),
      reader: new DiscussionAttachmentReader(prisma, storage), metadata: new DiscussionAttachmentMetadataReader(prisma),
      admission: new DiscussionAttachmentAdmission(this.redis) };
    this.cleanup = new DiscussionAttachmentCleanup(prisma, storage);
  }

  requireEnabled(): AttachmentHttpServices {
    if (!this.services) throw new NotFoundException('Attachment not found');
    return this.services;
  }

  async onModuleInit(): Promise<void> {
    if (this.redis) {
      try {
        await withStartupTimeout(
          'Attachment admission Redis',
          this.redis.connect(),
          5000,
        );
      } catch {
        // Admission requests fail closed while Redis is unavailable.
      }
    }
    const cleanup = this.cleanup;
    if (!cleanup) return;
    this.timer = setInterval(() => {
      if (this.cleanupRun) return;
      this.cleanupRun = cleanup.sweep().catch(() => 0);
      void this.cleanupRun.finally(() => { this.cleanupRun = undefined; });
    }, 60_000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.cleanupRun;
    this.redis?.disconnect();
    this.client?.destroy();
  }
}
