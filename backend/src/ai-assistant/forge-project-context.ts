import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { AssistantProjectMetrics } from './ai-assistant-metrics.js';
import type { ForgeConversationSource } from './forge-conversation-answer.js';

export type ProjectSourceKind = 'GENERAL_MESSAGE' | 'TASK_COMMENT' | 'ANNOUNCEMENT' | 'TASK' | 'PROJECT_METRICS';
export type ProjectCitation = {
  kind: ProjectSourceKind;
  sourceId: string;
  taskId: string | null;
  parentId: string | null;
  label: string;
};
export type ProjectEvidence = ForgeConversationSource & { citation: ProjectCitation };
const PER_KIND = 20;
const TASK_LIMIT = 19;

// Limit JSON-encoded UTF-8, including escape characters, without splitting code points.
function bounded(value: string, bytes: number): string {
  let result = '';
  let used = 2; // JSON quotes
  for (const char of value) {
    const size = Buffer.byteLength(JSON.stringify(char), 'utf8') - 2;
    if (used + size > bytes) break;
    result += char;
    used += size;
  }
  return result;
}

/** Called only after the caller checks current project access and project consent. */
export async function readForgeProjectContext(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  cutoff: Date | null,
  metrics: AssistantProjectMetrics,
) {
  const scope = { organizationId, projectId };
  const timeFilter = cutoff ? { createdAt: { gte: cutoff } } : {};
  const order = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
  const project = await tx.project.findFirstOrThrow({
    where: { id: projectId, organizationId }, select: { name: true },
  });
  const general = await tx.projectGeneralMessage.findMany({
    where: { ...scope, deletedAt: null, ...timeFilter },
    orderBy: order, take: PER_KIND + 1,
    select: { id: true, parentId: true, content: true, createdAt: true,
      updatedAt: true, author: { select: { name: true } } },
  });
  const comments = await tx.taskComment.findMany({
    where: { organizationId, deletedAt: null, ...timeFilter,
      task: { ...scope, deletedAt: null } },
    orderBy: order, take: PER_KIND + 1,
    select: { id: true, taskId: true, parentId: true, content: true,
      createdAt: true, updatedAt: true, task: { select: { title: true } },
      author: { select: { user: { select: { name: true } } } } },
  });
  const announcements = await tx.projectAnnouncement.findMany({
    where: { ...scope, deletedAt: null, ...timeFilter },
    orderBy: order, take: PER_KIND + 1,
    select: { id: true, title: true, body: true, priority: true, pinned: true,
      createdAt: true, updatedAt: true, author: { select: { name: true } } },
  });
  // Current task snapshots are not historical messages. For catch-up, include only updated tasks.
  const tasks = await tx.task.findMany({
    where: { ...scope, deletedAt: null, ...(cutoff ? { updatedAt: { gte: cutoff } } : {}) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: TASK_LIMIT + 1,
    select: { id: true, title: true, status: true, priority: true, dueDate: true,
      startDate: true, updatedAt: true,
      dependencies: { where: { ...scope, blockingTask: { ...scope, deletedAt: null } },
        orderBy: { blockingTaskId: 'asc' }, take: 4,
        select: { blockingTask: { select: { title: true, status: true } } } },
    },
  });
  let truncatedMessages = false;
  const sources: ProjectEvidence[] = [];
  function add(kind: ProjectSourceKind, sourceId: string, taskId: string | null,
    parentId: string | null, label: string, author: string, date: Date, content: string) {
    const shortLabel = bounded(label, 130);
    const shortAuthor = bounded(author, 90);
    const shortContent = bounded(content, 530);
    truncatedMessages ||= shortLabel !== label || shortAuthor !== author || shortContent !== content;
    sources.push({ id: `${kind}:${sourceId}`, authorName: shortAuthor,
      createdAt: date.toISOString(), parentId, content: shortContent,
      citation: { kind, sourceId, taskId, parentId, label: shortLabel } });
  }
  for (const m of general.slice(0, PER_KIND)) {
    add('GENERAL_MESSAGE', m.id, null, m.parentId, '# General', m.author.name, m.createdAt, m.content);
  }
  for (const m of comments.slice(0, PER_KIND)) {
    add('TASK_COMMENT', m.id, m.taskId, m.parentId, m.task.title, m.author.user.name, m.createdAt, m.content);
  }
  for (const a of announcements.slice(0, PER_KIND)) {
    add('ANNOUNCEMENT', a.id, null, null, a.title, a.author.name, a.createdAt,
      `Priority: ${a.priority}; pinned: ${a.pinned}. ${a.body}`);
  }
  for (const t of tasks.slice(0, TASK_LIMIT)) {
    truncatedMessages ||= t.dependencies.length > 3;
    const blockers = t.dependencies.slice(0, 3).map(d => {
      const title = bounded(d.blockingTask.title, 70);
      truncatedMessages ||= title !== d.blockingTask.title;
      return `${title} (${d.blockingTask.status})`;
    }).join('; ');
    add('TASK', t.id, t.id, null, t.title, 'Current task record', t.updatedAt,
      `Status: ${t.status}; priority: ${t.priority}; start: ${t.startDate?.toISOString() ?? 'unset'}; due: ${t.dueDate?.toISOString() ?? 'unset'}. Dependencies (up to 3): ${blockers || 'none visible'}.${t.dependencies.length > 3 ? ' More dependencies not included.' : ''}`);
  }
  add('PROJECT_METRICS', projectId, null, null, 'Current project task metrics', 'TaskForge database', new Date(),
    `Current live tasks (includes subtasks): total ${metrics.total}; TODO ${metrics.todo}; in progress ${metrics.inProgress}; in review ${metrics.inReview}; done ${metrics.completed}; overdue ${metrics.overdue}; blocked by unfinished dependencies ${metrics.blocked}; completion by done-task count ${metrics.completionPercentage}%.`);
  const hasEarlierMessages = [general, comments, announcements].some(rows => rows.length > PER_KIND) || tasks.length > TASK_LIMIT;
  const taskTitle = bounded(project.name, 200);
  truncatedMessages ||= taskTitle !== project.name;
  // Include the full selected rows, including update timestamps and omitted text, in the revalidation signature.
  const signature = createHash('sha256').update(JSON.stringify({ project, general, comments, announcements, tasks, metrics })).digest('hex');
  return { sources, signature, taskTitle, hasEarlierMessages, truncatedMessages };
}
