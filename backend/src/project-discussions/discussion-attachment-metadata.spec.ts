import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DiscussionAttachmentMetadataReader } from './discussion-attachment-metadata.js';

const userId = '11111111-1111-4111-8111-111111111111';
const org = '22222222-2222-4222-8222-222222222222';
const project = '33333333-3333-4333-8333-333333333333';
const parent = '44444444-4444-4444-8444-444444444444';
const id = '55555555-5555-4555-8555-555555555555';
function fixture() {
  const row = { id, parentId: parent, fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, slot: 1, objectKey: 'private', sha256: 'private' };
  const query = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => [row]);
  const reader = new DiscussionAttachmentMetadataReader({ $queryRaw: query } as unknown as PrismaService);
  const session = { userId, authVersion: 4, expiresAt: Date.now() + 60_000 };
  return { query, session, list: (ids: unknown = parent, kind: unknown = 'GENERAL') => reader.list(session, org, project, kind, ids) };
}
describe('attachment metadata', () => {
  it('projects only public fields and requires authorization and live parent predicates', async () => {
    const f = fixture();
    expect(await f.list()).toEqual([{ id, parentId: parent, fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, slot: 1 }]);
    const sql = f.query.mock.calls[0]?.[0].join('');
    expect(sql).toContain('"authVersion"'); expect(sql).toContain('"ProjectMember"'); expect(sql).toContain('"deletedAt" IS NULL');
    expect(f.query.mock.calls[0]).toContain(org); expect(f.query.mock.calls[0]).toContain(project);
  });
  it('returns no metadata when no authorized parent is found', async () => {
    const f = fixture(); f.query.mockResolvedValueOnce([]); expect(await f.list()).toEqual([]);
  });
  it('rejects malformed or duplicate parent IDs and invalid kinds before a query', async () => {
    const f = fixture();
    await expect(f.list(`${parent},${parent}`)).rejects.toThrow(); await expect(f.list('bad')).rejects.toThrow(); await expect(f.list(parent, 'OTHER')).rejects.toThrow();
    expect(f.query).not.toHaveBeenCalled();
  });
  it('rejects expired sessions without querying', async () => {
    const f = fixture(); f.session.expiresAt = Date.now() - 1; await expect(f.list()).rejects.toThrow(); expect(f.query).not.toHaveBeenCalled();
  });
});
