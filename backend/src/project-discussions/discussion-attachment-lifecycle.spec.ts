import { describe, expect, it, vi } from 'vitest';
import { DiscussionAttachmentKind, DiscussionAttachmentState } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { AttachmentScope } from './discussion-attachment-stage.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { bindReadyDiscussionAttachments, DiscussionAttachmentReader } from './discussion-attachment-lifecycle.js';

const userId = '00000000-0000-4000-8000-000000000001';
const organizationId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const parentId = '00000000-0000-4000-8000-000000000004';
const first = '00000000-0000-4000-8000-000000000005';
const second = '00000000-0000-4000-8000-000000000006';
const scope: AttachmentScope = { organizationId, projectId, kind: DiscussionAttachmentKind.GENERAL };

function binding(role = 'ADMIN') {
  const query = vi.fn((strings: TemplateStringsArray) => strings.join('').includes('FROM "OrganizationMember"') ? [{ role }] : [{ id: 'allowed' }]);
  const updateMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  const tx = { $queryRaw: query, discussionAttachment: { updateMany } } as unknown as Prisma.TransactionClient;
  return { query, updateMany, bind: (ids: unknown, target = scope) => bindReadyDiscussionAttachments(tx, userId, target, parentId, ids) };
}

function reader() {
  const row = { id: first, fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, objectKey: `discussion-attachments/${first}`, sha256: 'a'.repeat(64) };
  const session = { userId, authVersion: 1, expiresAt: Date.now() + 60000 };
  const query = vi.fn(async (_strings: TemplateStringsArray) => [row]);
  const prisma = { $queryRaw: query } as unknown as PrismaService;
  const get = vi.fn(async (_key: string, _size: number, _digest: string) => Buffer.from('notes'));
  const service = new DiscussionAttachmentReader(prisma, { get });
  return { row, query, get, session, read: () => service.read(session, organizationId, projectId, first) };
}

describe('attachment binding within parent transaction', () => {
  it('scopes every conditional update to the uploader, project, ready state and unexpired draft', async () => {
    const f = binding();
    await f.bind([second, first]);
    expect(f.updateMany).toHaveBeenCalledTimes(2);
    expect(f.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ id: first, uploaderId: userId, organizationId, projectId, taskId: null, state: DiscussionAttachmentState.READY, expiresAt: { gt: expect.any(Date) } }), data: { generalMessageId: parentId, slot: 2, expiresAt: null, state: DiscussionAttachmentState.ATTACHED } }));
    expect(f.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ data: expect.objectContaining({ slot: 1 }) }));
  });
  it('rejects duplicate IDs before queries and writes', async () => {
    const f = binding(); await expect(f.bind([first, first])).rejects.toThrow('Invalid attachment selection');
    expect(f.query).not.toHaveBeenCalled(); expect(f.updateMany).not.toHaveBeenCalled();
  });
  it('does not query on an empty attachment list', async () => {
    const f = binding(); await f.bind([]); expect(f.query).not.toHaveBeenCalled();
  });
  it('rejects a stale or foreign staged ID and propagates failure to the parent transaction', async () => {
    const f = binding(); f.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await expect(f.bind([first, second])).rejects.toThrow('Invalid attachment selection');
  });
  it('rejects employee announcement attachments', async () => {
    const f = binding('EMPLOYEE'); await expect(f.bind([first], { ...scope, kind: DiscussionAttachmentKind.ANNOUNCEMENT })).rejects.toThrow('Invalid attachment selection');
    expect(f.updateMany).not.toHaveBeenCalled();
  });
  it('rejects an unassigned manager', async () => {
    const f = binding('MANAGER'); f.query.mockReturnValueOnce([{ id: 'allowed' }]).mockReturnValueOnce([{ role: 'MANAGER' }]).mockReturnValueOnce([]);
    await expect(f.bind([first])).rejects.toThrow('Invalid attachment selection'); expect(f.updateMany).not.toHaveBeenCalled();
  });
});

describe('authorized attachment read', () => {
  it('revalidates access after a verified storage read and omits internal keys', async () => {
    const f = reader(); const result = await f.read();
    expect(f.query).toHaveBeenCalledTimes(2); expect(f.get).toHaveBeenCalledWith(f.row.objectKey, 5, f.row.sha256);
    expect(result).toEqual({ bytes: Buffer.from('notes'), fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5 });
  });
  it('never reads storage for missing, deleted or inaccessible rows', async () => {
    const f = reader(); f.query.mockResolvedValueOnce([]); await expect(f.read()).rejects.toThrow('Attachment not found'); expect(f.get).not.toHaveBeenCalled();
  });
  it('does not release bytes when permission disappears during a read', async () => {
    const f = reader(); f.query.mockResolvedValueOnce([f.row]).mockResolvedValueOnce([]); await expect(f.read()).rejects.toThrow('Attachment not found');
    expect(f.get).toHaveBeenCalledTimes(1);
  });
  it('rejects changed storage identity before returning bytes', async () => {
    const f = reader(); f.query.mockResolvedValueOnce([f.row]).mockResolvedValueOnce([{ ...f.row, sha256: 'b'.repeat(64) }]); await expect(f.read()).rejects.toThrow('Attachment not found');
  });
  it('rejects expired sessions without contacting storage', async () => {
    const f = reader(); f.session.expiresAt = Date.now() - 1; await expect(f.read()).rejects.toThrow('Attachment not found'); expect(f.get).not.toHaveBeenCalled();
  });
  it('sanitizes a storage failure', async () => {
    const f = reader(); f.get.mockRejectedValueOnce(new Error('private storage error')); await expect(f.read()).rejects.toThrow('Attachment temporarily unavailable');
  });
});
