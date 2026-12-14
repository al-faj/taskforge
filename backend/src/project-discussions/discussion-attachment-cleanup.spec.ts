import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DiscussionAttachmentCleanup } from './discussion-attachment-cleanup.js';

const row = { id: '11111111-1111-4111-8111-111111111111', objectKey: 'discussion-attachments/11111111-1111-4111-8111-111111111111' };
function fixture() {
  const query = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => [row]);
  const remove = vi.fn(async (_key: string) => {});
  const deleteMany = vi.fn(async (_args: unknown) => ({ count: 1 }));
  const cleanup = new DiscussionAttachmentCleanup({ $queryRaw: query, discussionAttachment: { deleteMany } } as unknown as PrismaService, { remove });
  return { query, remove, deleteMany, cleanup };
}
describe('attachment cleanup', () => {
  it('claims bounded terminal rows before storage removal and conditionally deletes metadata', async () => {
    const f = fixture(); expect(await f.cleanup.sweep()).toBe(1);
    expect(f.remove).toHaveBeenCalledWith(row.objectKey);
    expect(f.deleteMany).toHaveBeenCalledWith({ where: { ...row, state: 'DELETE_PENDING' } });
    const sql = f.query.mock.calls[0]?.[0].join(''); expect(sql).toContain('SKIP LOCKED'); expect(sql).toContain('"expiresAt"'); expect(sql).toContain('"deletedAt"');
    expect(f.query.mock.invocationCallOrder[0]).toBeLessThan(f.remove.mock.invocationCallOrder[0]!);
    expect(f.remove.mock.invocationCallOrder[0]).toBeLessThan(f.deleteMany.mock.invocationCallOrder[0]!);
  });
  it('retains terminal metadata when storage removal fails', async () => {
    const f = fixture(); f.remove.mockRejectedValueOnce(new Error('private detail')); expect(await f.cleanup.sweep()).toBe(0); expect(f.deleteMany).not.toHaveBeenCalled();
  });
  it('does not contact storage if claim fails', async () => {
    const f = fixture(); f.query.mockRejectedValueOnce(new Error('private detail')); expect(await f.cleanup.sweep()).toBe(0); expect(f.remove).not.toHaveBeenCalled();
  });
  it('does not overlap sweeps', async () => {
    const f = fixture(); const first = f.cleanup.sweep(); expect(await f.cleanup.sweep()).toBe(0); await first; expect(f.query).toHaveBeenCalledTimes(1);
  });
});
