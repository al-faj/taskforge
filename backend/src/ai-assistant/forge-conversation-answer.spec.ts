import { describe, expect, it } from 'vitest';
import { ForgeConversationProviderHttpError, generateForgeConversationAnswer, parseForgeConversationAnswer } from './forge-conversation-answer.js';

const messages = [
  { id: 'message-a', authorName: 'Alex', createdAt: '2026-12-13T12:00:00.000Z', parentId: null, content: 'API ready' },
  { id: 'message-b', authorName: 'Robin', createdAt: '2026-12-13T12:01:00.000Z', parentId: null, content: 'Need QA' },
];

describe('Forge conversation answer validation', () => {
  it('maps selected evidence indexes to exact comment IDs', () => {
    expect(parseForgeConversationAnswer({
      answer: 'The team needs QA.',
      sourceIndexes: [1, 0, 1],
      insufficientContext: false,
    }, messages)).toEqual({
      answer: 'The team needs QA.',
      citedCommentIds: ['message-b', 'message-a'],
      insufficientContext: false,
    });
  });
  it('rejects invented citations', () => {
    expect(() => parseForgeConversationAnswer({
      answer: 'Claim', sourceIndexes: [2], insufficientContext: false,
    }, messages)).toThrow();
  });
  it('rejects uncited confident claims', () => {
    expect(() => parseForgeConversationAnswer({
      answer: 'Claim', sourceIndexes: [], insufficientContext: false,
    }, messages)).toThrow();
  });
  it('allows an explicit insufficient-context response', () => {
    expect(parseForgeConversationAnswer({
      answer: 'There is not enough information.',
      sourceIndexes: [], insufficientContext: true,
    }, messages).insufficientContext).toBe(true);
  });
  it('rejects unexpected provider fields', () => {
    expect(() => parseForgeConversationAnswer({
      answer: 'Claim', sourceIndexes: [0], insufficientContext: false,
      debug: 'injected',
    }, messages)).toThrow();
  });
});

describe('Forge provider HTTP failures', () => {
  it.each([503, 429, 400])('reports only the status for HTTP %s', async status => {
    const request: typeof fetch = async () => new Response('synthetic private provider detail', { status });
    const promise = generateForgeConversationAnswer('synthetic_test_key_not_a_real_secret', {
      mode: 'SUMMARIZE', question: '', taskTitle: 'Demo', sources: messages,
      hasEarlierMessages: false, truncatedMessages: false,
    }, request);
    await expect(promise).rejects.toBeInstanceOf(ForgeConversationProviderHttpError);
    await expect(promise).rejects.toMatchObject({ status, message: 'Forge AI provider unavailable' });
  });
});
