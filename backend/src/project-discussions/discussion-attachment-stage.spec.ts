import { describe, expect, it, vi } from 'vitest';
import { DiscussionAttachmentKind, DiscussionAttachmentState, Role, ProjectStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ATTACHMENT_STORAGE_LIMITS, DiscussionAttachmentStage, type AttachmentScope } from './discussion-attachment-stage.js';
import type { AttachmentScanResult } from './discussion-attachment-scanner.js';

const ids = ['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003'];
function fixture(role: Role = Role.ADMIN) {
  const session = { userId: ids[0]!, authVersion: 1, expiresAt: Date.now() + 60000 };
  const scope: AttachmentScope = { organizationId: ids[1]!, projectId: ids[2]!, kind: DiscussionAttachmentKind.GENERAL };
  const state = { role, member: true, authVersion: 1, project: true, assigned: true, count: 0, usage: { totalBytes: BigInt(0), totalFiles: BigInt(0), organizationBytes: BigInt(0), organizationFiles: BigInt(0) } };
  const query = vi.fn((strings: TemplateStringsArray) => {
    const sql = strings.join('');
    if (sql.includes('FROM "User"')) return [{ authVersion: state.authVersion }];
    if (sql.includes('FROM "Project"')) return state.project ? [{ status: ProjectStatus.ACTIVE }] : [];
    if (sql.includes('FROM "OrganizationMember"')) return state.member ? [{ role: state.role }] : [];
    if (sql.includes('FROM "ProjectMember"')) return state.assigned ? [{ id: 'member' }] : [];
    if (sql.includes('FROM "Task"')) return [{ id: 'task' }];
    if (sql.includes('pg_advisory_xact_lock')) return [{ locked: 1 }];
    if (sql.includes('FROM "DiscussionAttachment"')) return [state.usage];
    throw new Error('Unexpected query');
  });
  const attachments = { count: vi.fn(async () => state.count), create: vi.fn(async (_args: unknown) => ({})), findFirst: vi.fn(async (_args: unknown) => ({ id: 'pending' })), updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })), deleteMany: vi.fn(async (_args: unknown) => ({ count: 1 })) };
  const tx = { $queryRaw: query, discussionAttachment: attachments };
  const prisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)), discussionAttachment: attachments } as unknown as PrismaService;
  const put = vi.fn(async (_key: string, _bytes: Buffer) => 'a'.repeat(64));
  const scan = vi.fn(async (_bytes: Buffer): Promise<AttachmentScanResult> => 'clean');
  const service = new DiscussionAttachmentStage(prisma, { put }, scan);
  const stage = (target = scope, input: unknown = Buffer.from('notes')) => service.stage(session, target, 'notes.txt', 'text/plain', input);
  return { stage, scope, state, query, attachments, put, scan };
}

describe('internal attachment staging', () => {
  it('reserves metadata, scans and stores, then marks ready without returning internal keys', async () => {
    const f = fixture();
    const result = await f.stage();
    expect(result).toMatchObject({ fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5 });
    expect(result).not.toHaveProperty('objectKey');
    expect(f.attachments.create).toHaveBeenCalledTimes(1);
    expect(f.scan).toHaveBeenCalledTimes(1);
    expect(f.put).toHaveBeenCalledTimes(1);
    expect(f.attachments.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { state: DiscussionAttachmentState.READY, sha256: 'a'.repeat(64) } }));
  });
  it.each(['notes', [1, 2], { length: 5 }, new Uint8Array([1, 2]), null].map(input => ({ input })))('rejects non-Buffer attachment data before reserving or scanning', async ({ input }) => {
    const f = fixture();
    await expect(f.stage(f.scope, input)).rejects.toThrow('Invalid attachment');
    expect(f.attachments.create).not.toHaveBeenCalled();
    expect(f.scan).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });
  it('denies nonmembers before scanning or storage', async () => {
    const f = fixture(); f.state.member = false;
    await expect(f.stage()).rejects.toThrow('Attachment access denied');
    expect(f.scan).not.toHaveBeenCalled(); expect(f.put).not.toHaveBeenCalled();
  });
  it('denies unassigned manager and employee announcement upload', async () => {
    const manager = fixture(Role.MANAGER); manager.state.assigned = false;
    await expect(manager.stage()).rejects.toThrow('Attachment access denied');
    const employee = fixture(Role.EMPLOYEE);
    await expect(employee.stage({ ...employee.scope, kind: DiscussionAttachmentKind.ANNOUNCEMENT })).rejects.toThrow('Attachment access denied');
    expect(manager.put).not.toHaveBeenCalled(); expect(employee.put).not.toHaveBeenCalled();
  });
  it('enforces outstanding file limit before scan', async () => {
    const f = fixture(); f.state.count = 5;
    await expect(f.stage()).rejects.toThrow('Attachment upload limit reached');
    expect(f.scan).not.toHaveBeenCalled();
  });
  it.each([
    ['organizationBytes', ATTACHMENT_STORAGE_LIMITS.organizationBytes - 4],
    ['organizationFiles', ATTACHMENT_STORAGE_LIMITS.organizationFiles],
    ['totalBytes', ATTACHMENT_STORAGE_LIMITS.databaseBytes - 4],
    ['totalFiles', ATTACHMENT_STORAGE_LIMITS.databaseFiles],
  ] as const)('rejects a reservation exceeding the shared %s ceiling', async (field, value) => {
    const f = fixture(); f.state.usage[field] = BigInt(value);
    await expect(f.stage()).rejects.toThrow('Attachment upload limit reached');
    expect(f.attachments.create).not.toHaveBeenCalled();
    expect(f.scan).not.toHaveBeenCalled(); expect(f.put).not.toHaveBeenCalled();
  });
  it('permits a reservation exactly at the byte and file ceilings', async () => {
    const f = fixture();
    f.state.usage = { totalBytes: BigInt(ATTACHMENT_STORAGE_LIMITS.databaseBytes - 5),
      totalFiles: BigInt(ATTACHMENT_STORAGE_LIMITS.databaseFiles - 1),
      organizationBytes: BigInt(ATTACHMENT_STORAGE_LIMITS.organizationBytes - 5),
      organizationFiles: BigInt(ATTACHMENT_STORAGE_LIMITS.organizationFiles - 1) };
    await expect(f.stage()).resolves.toMatchObject({ sizeBytes: 5 });
    const queries = f.query.mock.calls.map(([sql]) => sql.join(''));
    expect(queries.findIndex(sql => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(queries.findIndex(sql => sql.includes('FROM "DiscussionAttachment"')));
  });
  it.each(['infected', 'unavailable'] as const)('fails closed on scanner %s', async result => {
    const f = fixture(); f.scan.mockResolvedValueOnce(result);
    await expect(f.stage()).rejects.toThrow();
    expect(f.put).not.toHaveBeenCalled(); expect(f.attachments.deleteMany).toHaveBeenCalledTimes(1);
  });
  it('rechecks access after scanner and before storage', async () => {
    const f = fixture(); f.scan.mockImplementationOnce(async () => { f.state.member = false; return 'clean'; });
    await expect(f.stage()).rejects.toThrow('Attachment access denied');
    expect(f.put).not.toHaveBeenCalled();
  });
  it('retains cleanup metadata when access changes during storage', async () => {
    const f = fixture(); f.put.mockImplementationOnce(async () => { f.state.authVersion = 2; return 'a'.repeat(64); });
    await expect(f.stage()).rejects.toThrow('Attachment access denied');
    expect(f.attachments.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { state: DiscussionAttachmentState.DELETE_PENDING } }));
    expect(f.attachments.deleteMany).not.toHaveBeenCalled();
  });
  it('sanitizes storage failures and retains the cleanup record', async () => {
    const f = fixture(); f.put.mockRejectedValueOnce(new Error('internal object storage credentials and key'));
    await expect(f.stage()).rejects.toThrow('Attachment temporarily unavailable');
    expect(f.attachments.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { state: DiscussionAttachmentState.DELETE_PENDING } }));
  });
});
