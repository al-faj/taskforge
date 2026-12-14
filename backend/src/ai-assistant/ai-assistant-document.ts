import { createHash } from 'node:crypto';
import type { readAssistantTaskPage } from './ai-assistant-source.js';

export const DOCUMENT_VERSION = 'task-document-v1';
export const CHUNK_SIZE = 1200;
export const CHUNK_OVERLAP = 150;
export const MAX_SOURCE_LENGTH = 12000;

export type AssistantTaskSource =
  Awaited<ReturnType<typeof readAssistantTaskPage>>['items'][number];

export interface AssistantChunk {
  taskId: string;
  chunkIndex: number;
  sourceHash: string;
  content: string;
}

function limitText(value: string, limit: number): string {
  return Array.from(value).slice(0, limit).join('');
}

export function buildTaskDocument(task: AssistantTaskSource) {
  const sections = [
    `Title: ${task.title}`,
    `Description: ${task.description ?? ''}`,
    `Status: ${task.status}`,
    `Priority: ${task.priority}`,
    `Due date: ${task.dueDate?.toISOString() ?? 'Not specified'}`,
    `Task type: ${task.parentId ? 'Subtask' : 'Root task'}`,
    'Checklist:',
    ...task.checklistItems.map(
      item => `${item.completed ? '[DONE]' : '[TODO]'} ${item.content}`,
    ),
    ...(task.checklistTruncated
      ? ['Additional checklist items omitted.'] : []),
    'Dependencies:',
    ...task.dependencies.map(
      item => `${item.blockingTask.title} (${item.blockingTask.status})`,
    ),
    ...(task.dependenciesTruncated
      ? ['Additional dependencies omitted.'] : []),
  ];

  const raw = sections.join('\n');
  const truncated = Array.from(raw).length > MAX_SOURCE_LENGTH;

  const content = truncated
    ? limitText(raw, MAX_SOURCE_LENGTH) + '\n[Source truncated]'
    : raw;

  const sourceHash = createHash('sha256')
    .update(DOCUMENT_VERSION)
    .update('\0')
    .update(content)
    .digest('hex');

  return { content, sourceHash, truncated };
}

export function chunkTask(task: AssistantTaskSource): AssistantChunk[] {
  const document = buildTaskDocument(task);
  const characters = Array.from(document.content);

  const chunks: AssistantChunk[] = [];

  const title = limitText(task.title, 180);

  for (
    let offset = 0;
    offset < characters.length;
    offset += CHUNK_SIZE - CHUNK_OVERLAP
  ) {
    const body = characters
      .slice(offset, offset + CHUNK_SIZE)
      .join('');

    chunks.push({
      taskId: task.id,
      chunkIndex: chunks.length,
      sourceHash: document.sourceHash,
      content: `Task: ${title}\n${body}`,
    });

    if (offset + CHUNK_SIZE >= characters.length) break;
  }

  return chunks;
}
