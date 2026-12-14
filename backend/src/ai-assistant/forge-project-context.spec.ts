import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { readForgeProjectContext } from './forge-project-context.js';
import { parseForgeConversationAnswer } from './forge-conversation-answer.js';

const date = new Date('2026-12-14T10:00:00.000Z');
const metrics = { total: 1, todo: 1, inProgress: 0, inReview: 0, completed: 0, overdue: 0, blocked: 1, completionPercentage: 0 };
const common = { id: 'same-id', createdAt: date, updatedAt: date, parentId: null };
function setup() {
  const general = vi.fn().mockResolvedValue([{ ...common, content: 'General update', author: { name: 'Alex' } }]);
  const comments = vi.fn().mockResolvedValue([{ ...common, taskId: 'task-1', content: 'QA pending', task: { title: 'API' }, author: { user: { name: 'Alex' } } }]);
  const announcements = vi.fn().mockResolvedValue([{ ...common, title: 'Release', body: 'Release moved', priority: 'IMPORTANT', pinned: true, author: { name: 'Alex' } }]);
  const tasks = vi.fn().mockResolvedValue([{ ...common, title: 'API', status: 'TODO', priority: 'HIGH', dueDate: date, startDate: null, dependencies: [{ blockingTask: { title: 'Review', status: 'TODO' } }] }]);
  const project = vi.fn().mockResolvedValue({ name: 'Project A' });
  const tx = { project: { findFirstOrThrow: project }, projectGeneralMessage: { findMany: general },
    taskComment: { findMany: comments }, projectAnnouncement: { findMany: announcements }, task: { findMany: tasks } } as unknown as Prisma.TransactionClient;
  return { general, comments, announcements, tasks, project, read: (cutoff: Date | null = null) => readForgeProjectContext(tx, 'org-1', 'project-1', cutoff, metrics) };
}

describe('Project Forge AI bounded evidence', () => {
  it('scopes each read, excludes deleted records and deleted tasks, and uses bounded retrieval', async () => {
    const { read, general, comments, announcements, tasks, project } = setup();
    const result = await read(date);
    const scope = { organizationId: 'org-1', projectId: 'project-1', deletedAt: null };
    expect(project).toHaveBeenCalledWith({ where: { id: 'project-1', organizationId: 'org-1' }, select: { name: true } });
    for (const query of [general, announcements]) {
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ where: { ...scope, createdAt: { gte: date } }, take: 21 }));
    }
    expect(comments).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org-1', deletedAt: null, createdAt: { gte: date }, task: scope }, take: 21 }));
    expect(tasks).toHaveBeenCalledWith(expect.objectContaining({ where: { ...scope, updatedAt: { gte: date } }, take: 20,
      select: expect.objectContaining({ dependencies: expect.objectContaining({ where: { organizationId: 'org-1', projectId: 'project-1', blockingTask: scope }, take: 4 }) }) }));
    expect(result.sources.map(s => s.citation.kind)).toEqual(['GENERAL_MESSAGE', 'TASK_COMMENT', 'ANNOUNCEMENT', 'TASK', 'PROJECT_METRICS']);
    expect(result.sources[3]?.content).toContain('Review (TODO)');
    expect(new Set(result.sources.map(s => s.id)).size).toBe(5);
    expect(parseForgeConversationAnswer({ answer: 'QA pending', sourceIndexes: [1], insufficientContext: false }, result.sources).citedCommentIds).toEqual(['TASK_COMMENT:same-id']);
  });

  it('caps each source category and bounds escaped Unicode without splitting characters', async () => {
    const { read, general } = setup();
    general.mockResolvedValue(Array.from({ length: 21 }, (_, i) => ({ ...common, id: String(i), content: '😀\\"'.repeat(1000), author: { name: 'Alex' } })));
    const result = await read();
    expect(result.sources.filter(s => s.citation.kind === 'GENERAL_MESSAGE')).toHaveLength(20);
    expect(result.hasEarlierMessages).toBe(true);
    expect(result.truncatedMessages).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result.sources[0]?.content), 'utf8')).toBeLessThanOrEqual(530);
    expect(result.sources[0]?.content).not.toContain('\ufffd');
  });

  it('detects edits and removed evidence in the revalidation signature', async () => {
    const { read, general } = setup();
    const first = await read();
    expect((await read()).signature).toBe(first.signature);
    general.mockResolvedValue([{ ...common, content: 'Edited update', author: { name: 'Alex' } }]);
    expect((await read()).signature).not.toBe(first.signature);
    general.mockResolvedValue([]);
    expect((await read()).signature).not.toBe(first.signature);
  });
});
