import type {
  AssistantEmbeddingProvider,
} from './ai-assistant-embedding.js';

import {
  EMBEDDING_DIMENSIONS,
  normalizeEmbedding,
} from './ai-assistant-vector.js';

export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';

const MODEL_RESOURCE = `models/${GEMINI_EMBEDDING_MODEL}`;

const ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/${MODEL_RESOURCE}:batchEmbedContents`;

const MAX_BATCH_SIZE = 12;
const MAX_CONTENT_BYTES = 6000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) {
    throw new Error('Embedding response unavailable');
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];

  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      total += value.byteLength;

      if (total > MAX_RESPONSE_BYTES) {
        throw new Error('Embedding response too large');
      }

      chunks.push(Buffer.from(value));
    }

    return JSON.parse(
      Buffer.concat(chunks).toString('utf8'),
    ) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class GeminiEmbeddingProvider
  implements AssistantEmbeddingProvider {

  readonly model = GEMINI_EMBEDDING_MODEL;
  readonly #apiKey: string;

  constructor(
    apiKey: string,
    private readonly request: typeof fetch = fetch,
  ) {
    if (
      typeof apiKey !== 'string' ||
      !/^[A-Za-z0-9._-]{20,256}$/.test(apiKey)
    ) {
      throw new Error('Invalid Gemini credential configuration');
    }

    this.#apiKey = apiKey;
  }

  async embed(
    contents: readonly string[],
    purpose: 'document' | 'query',
  ): Promise<number[][]> {
    if (
      !Array.isArray(contents) ||
      contents.length < 1 ||
      contents.length > MAX_BATCH_SIZE
    ) {
      throw new Error('Invalid embedding batch size');
    }

    if (
      purpose !== 'document' &&
      purpose !== 'query'
    ) {
      throw new Error('Invalid embedding purpose');
    }

    for (const content of contents) {
      if (
        typeof content !== 'string' ||
        !content.trim() ||
        Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES
      ) {
        throw new Error('Invalid embedding content');
      }
    }

    const taskType = purpose === 'document'
      ? 'RETRIEVAL_DOCUMENT'
      : 'RETRIEVAL_QUERY';

    let response: Response;

    try {
      response = await this.request(ENDPOINT, {
        method: 'POST',

        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.#apiKey,
        },

        redirect: 'error',

        signal: AbortSignal.timeout(20_000),

        body: JSON.stringify({
          requests: contents.map(text => ({
            model: MODEL_RESOURCE,
            content: {
              parts: [{ text }],
            },
            taskType,
            outputDimensionality: EMBEDDING_DIMENSIONS,
          })),
        }),
      });
    } catch {
      throw new Error('Gemini embedding transport failed');
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);

      throw new Error(
        `Gemini embedding HTTP ${response.status}`,
      );
    }

    try {
      const body = await readBoundedJson(response) as {
        embeddings?: { values?: unknown }[];
      };

      if (
        !Array.isArray(body?.embeddings) ||
        body.embeddings.length !== contents.length
      ) {
        throw new Error('Invalid response count');
      }

      return body.embeddings.map(
        item => normalizeEmbedding(item?.values),
      );
    } catch {
      throw new Error('Invalid Gemini embedding response');
    }
  }
}
