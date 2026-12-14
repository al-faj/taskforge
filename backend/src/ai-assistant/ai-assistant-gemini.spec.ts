import { describe, expect, it, vi } from 'vitest';

import {
  GeminiEmbeddingProvider,
} from './ai-assistant-gemini.js';

const key = 'synthetic_key_for_unit_testing_only';

const vector = [1, ...Array(767).fill(0)];

function setup() {
  const request = vi.fn<typeof fetch>();

  request.mockImplementation(async () =>
    Response.json({
      embeddings: [{ values: vector }],
    }),
  );

  return {
    request,
    provider: new GeminiEmbeddingProvider(key, request),
  };
}

describe('Gemini embedding provider', () => {
  it('generates normalized 768-dimensional embeddings', async () => {
    const { provider } = setup();

    const result = await provider.embed(['Synthetic task'], 'document');

    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(768);
    expect(Math.hypot(...result[0]!)).toBeCloseTo(1);
  });

  it.each([
    ['document', 'RETRIEVAL_DOCUMENT'],
    ['query', 'RETRIEVAL_QUERY'],
  ] as const)('uses correct task type for %s', async (purpose, taskType) => {
    const { provider, request } = setup();

    await provider.embed(['Synthetic text'], purpose);

    const [url, options] = request.mock.calls[0]!;

    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
    );

    expect(options?.redirect).toBe('error');

    expect(typeof options?.body).toBe('string');
    const body = JSON.parse(
      typeof options?.body === 'string' ? options.body : '',
    );

    expect(body.requests[0].taskType).toBe(taskType);
    expect(body.requests[0].outputDimensionality).toBe(768);
  });

  it('rejects oversized requests before contacting Gemini', async () => {
    const { provider, request } = setup();

    await expect(
      provider.embed(['x'.repeat(6001)], 'document'),
    ).rejects.toThrow('Invalid embedding content');

    expect(request).not.toHaveBeenCalled();
  });

  it('rejects incorrect embedding dimensions', async () => {
    const { provider, request } = setup();

    request.mockResolvedValueOnce(
      Response.json({
        embeddings: [{ values: [1, 2] }],
      }),
    );

    await expect(
      provider.embed(['Synthetic task'], 'document'),
    ).rejects.toThrow('Invalid Gemini embedding response');
  });

  it('rejects incorrect response counts', async () => {
    const { provider, request } = setup();

    request.mockResolvedValueOnce(
      Response.json({ embeddings: [] }),
    );

    await expect(
      provider.embed(['Synthetic task'], 'document'),
    ).rejects.toThrow('Invalid Gemini embedding response');
  });

  it('does not retry provider quota failures', async () => {
    const { provider, request } = setup();

    request.mockResolvedValueOnce(
      new Response('private provider message', { status: 429 }),
    );

    await expect(
      provider.embed(['Synthetic task'], 'document'),
    ).rejects.toThrow('Gemini embedding HTTP 429');

    expect(request).toHaveBeenCalledTimes(1);
  });

  it('sanitizes transport failures', async () => {
    const { provider, request } = setup();

    request.mockRejectedValueOnce(
      new Error('private transport details'),
    );

    await expect(
      provider.embed(['Synthetic task'], 'document'),
    ).rejects.toThrow('Gemini embedding transport failed');
  });

  it('rejects oversized provider responses', async () => {
    const { provider, request } = setup();

    request.mockResolvedValueOnce(
      new Response('x'.repeat(600000)),
    );

    await expect(
      provider.embed(['Synthetic task'], 'document'),
    ).rejects.toThrow('Invalid Gemini embedding response');
  });
});

it.skipIf(!process.env.TASKFORGE_RAG_LIVE_KEY)(
  'verifies live Gemini document and query embeddings',
  async () => {
    const provider = new GeminiEmbeddingProvider(
      process.env.TASKFORGE_RAG_LIVE_KEY!,
    );

    const documents = await provider.embed([
      'Implement product catalog search and filtering.',
      'Configure office lighting and air conditioning.',
    ], 'document');

    const query = await provider.embed([
      'How can customers search for products?',
    ], 'query');

    expect(documents).toHaveLength(2);
    expect(query).toHaveLength(1);

    const similarity = (a: number[], b: number[]) =>
      a.reduce((sum, value, index) =>
        sum + value * b[index]!, 0);

    expect(
      similarity(documents[0]!, query[0]!),
    ).toBeGreaterThan(
      similarity(documents[1]!, query[0]!),
    );

    console.log('PASS: Live Gemini semantic relevance');
  },
  60_000,
);
