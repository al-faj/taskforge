import { describe, expect, it } from 'vitest';
import { TaskStatus, TaskPriority } from '@prisma/client';

import {
  buildTaskDocument,
  chunkTask,
  CHUNK_SIZE,
  type AssistantTaskSource,
} from './ai-assistant-document.js';

import {
  normalizeEmbedding,
  toPgVector,
  EMBEDDING_DIMENSIONS,
} from './ai-assistant-vector.js';

function task(
  overrides: Partial<AssistantTaskSource> = {},
): AssistantTaskSource {
  return {
    id: 'synthetic-task',
    title: 'Build catalog API',
    description: 'Implement product search',
    status: TaskStatus.TODO,
    priority: TaskPriority.HIGH,
    parentId: null,
    dueDate: null,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    checklistItems: [
      { content: 'Create endpoint', completed: false },
    ],
    dependencies: [
      {
        blockingTaskId: 'dependency-1',
        blockingTask: {
          title: 'Database setup',
          status: TaskStatus.TODO,
        },
      },
    ],
    checklistTruncated: false,
    dependenciesTruncated: false,
    ...overrides,
  };
}

describe('Assistant task documents', () => {
  it('includes relevant project task context', () => {
    const document = buildTaskDocument(task());

    expect(document.content).toContain('Build catalog API');
    expect(document.content).toContain('Implement product search');
    expect(document.content).toContain('Status: TODO');
    expect(document.content).toContain('[TODO] Create endpoint');
    expect(document.content).toContain('Database setup (TODO)');
  });

  it('produces deterministic source hashes', () => {
    expect(buildTaskDocument(task()).sourceHash)
      .toBe(buildTaskDocument(task()).sourceHash);
  });

  it('detects changed task descriptions', () => {
    expect(buildTaskDocument(task()).sourceHash).not.toBe(
      buildTaskDocument(task({ description: 'Changed' })).sourceHash,
    );
  });

  it('detects changed task status', () => {
    expect(buildTaskDocument(task()).sourceHash).not.toBe(
      buildTaskDocument(task({ status: TaskStatus.DONE })).sourceHash,
    );
  });

  it('detects checklist changes', () => {
    const changed = task({
      checklistItems: [
        { content: 'Create endpoint', completed: true },
      ],
    });

    expect(buildTaskDocument(task()).sourceHash)
      .not.toBe(buildTaskDocument(changed).sourceHash);
  });

  it('detects dependency status changes', () => {
    const changed = task({
      dependencies: [
        {
          blockingTaskId: 'dependency-1',
          blockingTask: {
            title: 'Database setup',
            status: TaskStatus.DONE,
          },
        },
      ],
    });

    expect(buildTaskDocument(task()).sourceHash)
      .not.toBe(buildTaskDocument(changed).sourceHash);
  });

  it('creates bounded overlapping chunks', () => {
    const chunks = chunkTask(task({
      description: 'Synthetic description '.repeat(150),
    }));

    expect(chunks.length).toBeGreaterThan(1);

    chunks.forEach((chunk, index) => {
      expect(chunk.chunkIndex).toBe(index);
      expect(chunk.taskId).toBe('synthetic-task');
      expect(chunk.sourceHash).toBe(chunks[0]!.sourceHash);
      expect(Array.from(chunk.content).length)
        .toBeLessThanOrEqual(CHUNK_SIZE + 187);
    });
  });

  it('bounds oversized source documents', () => {
    const document = buildTaskDocument(task({
      description: 'a'.repeat(50000),
    }));

    expect(document.truncated).toBe(true);
    expect(document.content).toContain('[Source truncated]');
    expect(document.content.length).toBeLessThan(12100);
  });

  it('does not split Unicode surrogate pairs', () => {
    const chunks = chunkTask(task({
      description: '🧬'.repeat(2500),
    }));

    for (const chunk of chunks) {
      expect(chunk.content.isWellFormed()).toBe(true);
    }
  });
});

describe('Assistant embedding validation', () => {
  const valid = () => [
    3, 4, ...Array(EMBEDDING_DIMENSIONS - 2).fill(0),
  ];

  it('normalizes a valid vector', () => {
    const result = normalizeEmbedding(valid());

    expect(result).toHaveLength(768);
    expect(Math.hypot(...result)).toBeCloseTo(1);
  });

  it('serializes parameterizable PostgreSQL vectors', () => {
    const result = JSON.parse(toPgVector(valid()));

    expect(result).toHaveLength(768);
  });

  it.each([null, [], [1, 2, 3], 'invalid'])(
    'rejects invalid dimensions',
    input => {
      expect(() => normalizeEmbedding(input)).toThrow();
    },
  );

  it('rejects NaN and infinite values', () => {
    for (const value of [NaN, Infinity, -Infinity]) {
      const vector = valid();
      vector[0] = value;

      expect(() => normalizeEmbedding(vector)).toThrow();
    }
  });

  it('rejects nonnumeric values', () => {
    const vector: unknown[] = valid();
    vector[0] = '3';

    expect(() => normalizeEmbedding(vector)).toThrow();
  });

  it('rejects zero vectors', () => {
    expect(() => normalizeEmbedding(
      Array(768).fill(0),
    )).toThrow();
  });
});
