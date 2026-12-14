import { describe, expect, it, vi } from 'vitest';

import {
  GeminiAnswerProvider,
  validateAssistantAnswer,
} from './ai-assistant-answer.js';

const sources = [
  { taskId: 'task-1', content: 'Build catalog API' },
  { taskId: 'task-2', content: 'Configure database' },
];

const valid = {
  answer: 'Database setup needs attention.',
  sourceIndexes: [1],
  insufficientContext: false,
};

const input = {
  question: 'What should we prioritize?',
  sources,
  metrics: {
    total: 2,
    todo: 2,
    inProgress: 0,
    inReview: 0,
    completed: 0,
    overdue: 1,
    blocked: 1,
    completionPercentage: 0,
  },
};

describe('Assistant answer validation', () => {
  it('maps citations to authorized source IDs', () => {
    expect(validateAssistantAnswer(valid, sources))
      .toEqual({
        answer: valid.answer,
        citedTaskIds: ['task-2'],
        insufficientContext: false,
      });
  });

  it.each([-1, 2, 100, 1.5, '1'])(
    'rejects invalid source index %s',
    index => {
      expect(() => validateAssistantAnswer({
        ...valid,
        sourceIndexes: [index],
      }, sources)).toThrow();
    },
  );

  it('rejects extra response properties', () => {
    expect(() => validateAssistantAnswer({
      ...valid,
      unauthorizedField: 'invalid',
    }, sources)).toThrow();
  });

  it('deduplicates source citations', () => {
    expect(validateAssistantAnswer({
      ...valid,
      sourceIndexes: [1, 1],
    }, sources).citedTaskIds).toEqual(['task-2']);
  });

  it('rejects oversized answers', () => {
    expect(() => validateAssistantAnswer({
      ...valid,
      answer: 'a'.repeat(6001),
    }, sources)).toThrow();
  });

  it('preserves insufficient-context information', () => {
    expect(validateAssistantAnswer({
      ...valid,
      sourceIndexes: [],
      insufficientContext: true,
    }, sources).insufficientContext).toBe(true);
  });

  it('generates a validated answer without tools', async () => {
    const request = vi.fn<typeof fetch>();

    request.mockResolvedValueOnce(
      Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify(valid),
            }],
          },
        }],
      }),
    );

    const provider = new GeminiAnswerProvider(
      'synthetic_key_for_testing',
      request,
    );

    const result = await provider.answer(input);

    expect(result.citedTaskIds).toEqual(['task-2']);

    const [, options] = request.mock.calls[0]!;
    expect(typeof options?.body).toBe('string');
    const body = JSON.parse(
      typeof options?.body === 'string' ? options.body : '',
    );

    expect(body.tools).toBeUndefined();
    expect(options?.redirect).toBe('error');

    expect(JSON.parse(body.contents[0].parts[0].text))
      .toMatchObject({
        verifiedMetrics: input.metrics,
      });
  });

  it('rejects incomplete provider responses', async () => {
    const request = vi.fn<typeof fetch>();

    request.mockResolvedValueOnce(
      Response.json({
        candidates: [{
          finishReason: 'MAX_TOKENS',
        }],
      }),
    );

    const provider = new GeminiAnswerProvider(
      'synthetic_key_for_testing',
      request,
    );

    await expect(provider.answer(input))
      .rejects.toThrow('answer generation failed');
  });

  it('sanitizes provider errors without retries', async () => {
    const request = vi.fn<typeof fetch>();

    request.mockResolvedValueOnce(
      new Response('private provider details', {
        status: 429,
      }),
    );

    const provider = new GeminiAnswerProvider(
      'synthetic_key_for_testing',
      request,
    );

    await expect(provider.answer(input))
      .rejects.toThrow('answer generation failed');

    expect(request).toHaveBeenCalledTimes(1);
  });
});
