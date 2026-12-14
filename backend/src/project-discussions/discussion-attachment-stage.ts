import { BadRequestException, ForbiddenException, ServiceUnavailableException, HttpException, HttpStatus } from '@nestjs/common';
import { DiscussionAttachmentKind, DiscussionAttachmentState, Prisma, ProjectStatus, Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_PER_MESSAGE, ATTACHMENT_STAGE_TTL_MS, createAttachmentIdentity, validateAttachmentMetadata } from './discussion-attachment-policy.js';
import { validateDiscussionAttachmentContent } from './discussion-attachment-content.js';
import type { AttachmentScanResult } from './discussion-attachment-scanner.js';
import type { DiscussionAttachmentStorage } from './discussion-attachment-storage.js';

export type AttachmentSession = Readonly<{ userId: string; authVersion: number; expiresAt: number }>;
export type AttachmentScope = Readonly<{ organizationId: string; projectId: string; kind: DiscussionAttachmentKind; taskId?: string }>;
const TRANSACTION = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 3000, timeout: 10000 };
const MAX_ACTIVE = 2;
const MAX_STAGED = ATTACHMENT_MAX_PER_MESSAGE;
// Development safety ceilings, not a subscription/billing policy. Count terminal
// metadata until cleanup confirms object deletion. All reservations share one
// transaction-scoped lock, including callers in different API processes.
export const ATTACHMENT_STORAGE_LIMITS = Object.freeze({
  organizationBytes: 1024 ** 3,
  organizationFiles: 1_000,
  databaseBytes: 10 * 1024 ** 3,
  databaseFiles: 10_000,
});
type StorageUsage = { totalBytes: bigint; totalFiles: bigint; organizationBytes: bigint; organizationFiles: bigint };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DENIED = 'Attachment access denied';
const UNAVAILABLE = 'Attachment temporarily unavailable';

function validateScope(scope: AttachmentScope): void {
  if (!ID.test(scope.organizationId) || !ID.test(scope.projectId) ||
      !Object.values(DiscussionAttachmentKind).includes(scope.kind) ||
      (scope.kind === DiscussionAttachmentKind.TASK ? typeof scope.taskId !== 'string' || !ID.test(scope.taskId) : scope.taskId !== undefined)) {
    throw new BadRequestException('Invalid attachment scope');
  }
}

/** Internal-only until the authenticated HTTP controller, shared rate limits and cleanup are wired. */
export class DiscussionAttachmentStage {
  private readonly active = new Set<string>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: Pick<DiscussionAttachmentStorage, 'put'>,
    private readonly scan: (bytes: Buffer) => Promise<AttachmentScanResult>,
  ) {}

  private async assertAccess(tx: Prisma.TransactionClient, session: AttachmentSession, scope: AttachmentScope, reserve: boolean): Promise<void> {
    if (!ID.test(session.userId) || !Number.isSafeInteger(session.authVersion) || session.authVersion < 0 ||
        !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) throw new ForbiddenException(DENIED);
    // A per-uploader lock serializes staging reservations even across API replicas.
    const users = reserve
      ? await tx.$queryRaw<{ authVersion: number }[]>`SELECT "authVersion" FROM "User" WHERE "id" = ${session.userId} FOR UPDATE`
      : await tx.$queryRaw<{ authVersion: number }[]>`SELECT "authVersion" FROM "User" WHERE "id" = ${session.userId} FOR SHARE`;
    if (users.length !== 1 || users[0]!.authVersion !== session.authVersion) throw new ForbiddenException(DENIED);
    const projects = await tx.$queryRaw<{ status: ProjectStatus }[]>`SELECT "status" FROM "Project" WHERE "id" = ${scope.projectId} AND "organizationId" = ${scope.organizationId} FOR SHARE`;
    if (projects.length !== 1 || projects[0]!.status !== ProjectStatus.ACTIVE) throw new ForbiddenException(DENIED);
    const members = await tx.$queryRaw<{ role: Role }[]>`SELECT "role" FROM "OrganizationMember" WHERE "organizationId" = ${scope.organizationId} AND "userId" = ${session.userId} FOR SHARE`;
    if (members.length !== 1) throw new ForbiddenException(DENIED);
    const role = members[0]!.role;
    if (role !== Role.ADMIN && role !== Role.MANAGER && role !== Role.EMPLOYEE) throw new ForbiddenException(DENIED);
    if (scope.kind === DiscussionAttachmentKind.ANNOUNCEMENT && role === Role.EMPLOYEE) throw new ForbiddenException(DENIED);
    // Use strict project membership for every non-admin attachment, including task discussions.
    if (role !== Role.ADMIN) {
      const assigned = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "ProjectMember" WHERE "organizationId" = ${scope.organizationId} AND "projectId" = ${scope.projectId} AND "userId" = ${session.userId} FOR SHARE`;
      if (assigned.length !== 1) throw new ForbiddenException(DENIED);
    }
    if (scope.kind === DiscussionAttachmentKind.TASK) {
      const tasks = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Task" WHERE "id" = ${scope.taskId} AND "organizationId" = ${scope.organizationId} AND "projectId" = ${scope.projectId} AND "deletedAt" IS NULL FOR SHARE`;
      if (tasks.length !== 1) throw new ForbiddenException(DENIED);
    }
    if (session.expiresAt <= Date.now()) throw new ForbiddenException(DENIED);
  }

  async stage(session: AttachmentSession, scope: AttachmentScope, fileName: string, contentType: string, input: unknown) {
    session = { ...session };
    scope = { ...scope };
    validateScope(scope);
    if (typeof input === 'string' || Array.isArray(input) || !Buffer.isBuffer(input) || input.byteLength > ATTACHMENT_MAX_BYTES) throw new BadRequestException('Invalid attachment');
    const metadata = validateAttachmentMetadata(fileName, contentType, input.byteLength);
    if (!metadata) throw new BadRequestException('Invalid attachment');
    if (this.active.size >= MAX_ACTIVE || this.active.has(session.userId)) throw new HttpException('Attachment upload limit reached', HttpStatus.TOO_MANY_REQUESTS);
    this.active.add(session.userId);
    const bytes = Buffer.from(input);
    const { id, objectKey } = createAttachmentIdentity();
    const expiresAt = new Date(Date.now() + ATTACHMENT_STAGE_TTL_MS);
    let reserved = false;
    let storageAttempted = false;
    try {
      await this.prisma.$transaction(async tx => {
        await this.assertAccess(tx, session, scope, true);
        // Count expired records too until cleanup completes, so failure cannot accumulate unbounded drafts.
        const count = await tx.discussionAttachment.count({ where: { uploaderId: session.userId, state: { not: DiscussionAttachmentState.ATTACHED } } });
        if (count >= MAX_STAGED) throw new HttpException('Attachment upload limit reached', HttpStatus.TOO_MANY_REQUESTS);
        // ReadCommitted ensures the aggregate sees previous reservations after the
        // advisory lock is acquired. No scanner or storage IO holds this lock.
        await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(742831, 31)`;
        const [usage] = await tx.$queryRaw<StorageUsage[]>`
          SELECT COALESCE(SUM("sizeBytes"), 0)::bigint AS "totalBytes",
                 COUNT(*) AS "totalFiles",
                 COALESCE(SUM("sizeBytes") FILTER (WHERE "organizationId" = ${scope.organizationId}), 0)::bigint AS "organizationBytes",
                 COUNT(*) FILTER (WHERE "organizationId" = ${scope.organizationId}) AS "organizationFiles"
          FROM "DiscussionAttachment"`;
        if (!usage || usage.totalBytes + BigInt(metadata.sizeBytes) > BigInt(ATTACHMENT_STORAGE_LIMITS.databaseBytes) ||
            usage.totalFiles >= BigInt(ATTACHMENT_STORAGE_LIMITS.databaseFiles) ||
            usage.organizationBytes + BigInt(metadata.sizeBytes) > BigInt(ATTACHMENT_STORAGE_LIMITS.organizationBytes) ||
            usage.organizationFiles >= BigInt(ATTACHMENT_STORAGE_LIMITS.organizationFiles)) {
          throw new HttpException('Attachment upload limit reached', HttpStatus.TOO_MANY_REQUESTS);
        }
        await tx.discussionAttachment.create({ data: { organizationId: scope.organizationId, projectId: scope.projectId, kind: scope.kind, taskId: scope.taskId, ...metadata, id, objectKey, uploaderId: session.userId, expiresAt } });
      }, TRANSACTION);
      reserved = true;
      if (!await validateDiscussionAttachmentContent(metadata.fileName, metadata.contentType, bytes)) throw new BadRequestException('Unsupported attachment content');
      const result = await this.scan(bytes);
      if (result === 'infected') throw new BadRequestException('Unsupported attachment content');
      if (result !== 'clean') throw new ServiceUnavailableException(UNAVAILABLE);
      await this.prisma.$transaction(async tx => {
        await this.assertAccess(tx, session, scope, false);
        const pending = await tx.discussionAttachment.findFirst({ where: { id, uploaderId: session.userId, state: DiscussionAttachmentState.PENDING_UPLOAD, expiresAt: { gt: new Date() } }, select: { id: true } });
        if (!pending) throw new ForbiddenException(DENIED);
      }, TRANSACTION);
      storageAttempted = true;
      const sha256 = await this.storage.put(objectKey, bytes).catch(() => { throw new ServiceUnavailableException(UNAVAILABLE); });
      if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new ServiceUnavailableException(UNAVAILABLE);
      await this.prisma.$transaction(async tx => {
        await this.assertAccess(tx, session, scope, false);
        const changed = await tx.discussionAttachment.updateMany({ where: { id, uploaderId: session.userId, state: DiscussionAttachmentState.PENDING_UPLOAD, expiresAt: { gt: new Date() } }, data: { state: DiscussionAttachmentState.READY, sha256 } });
        if (changed.count !== 1) throw new ForbiddenException(DENIED);
      }, TRANSACTION);
      return { id, ...metadata, expiresAt };
    } catch (error) {
      if (reserved) {
        // Retain metadata for eventual cleanup, including ambiguous storage timeouts.
        // Never delete an object synchronously while a remote write could still finish.
        try {
          const where = { id, uploaderId: session.userId, state: DiscussionAttachmentState.PENDING_UPLOAD };
          if (storageAttempted) {
            await this.prisma.discussionAttachment.updateMany({ where, data: { state: DiscussionAttachmentState.DELETE_PENDING } });
          } else {
            await this.prisma.discussionAttachment.deleteMany({ where });
          }
        } catch { /* expired pending rows must also be swept by the cleanup worker */ }
      }
      if (error instanceof BadRequestException || error instanceof ForbiddenException || error instanceof ServiceUnavailableException || (error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS)) throw error;
      throw new ServiceUnavailableException(UNAVAILABLE);
    } finally {
      this.active.delete(session.userId);
    }
  }
}
