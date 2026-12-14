export const EMBEDDING_DIMENSIONS = 768;

export function normalizeEmbedding(input: unknown): number[] {
  if (
    !Array.isArray(input) ||
    input.length !== EMBEDDING_DIMENSIONS
  ) {
    throw new Error('Invalid embedding dimensions');
  }

  if (
    input.some(
      value => typeof value !== 'number' || !Number.isFinite(value),
    )
  ) {
    throw new Error('Invalid embedding values');
  }

  const norm = Math.hypot(...input);

  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error('Invalid embedding magnitude');
  }

  const result = input.map(value => Math.fround(value / norm));

  if (
    result.some(value => !Number.isFinite(value)) ||
    result.every(value => value === 0)
  ) {
    throw new Error('Invalid normalized embedding');
  }

  return result;
}

export function toPgVector(input: unknown): string {
  return JSON.stringify(normalizeEmbedding(input));
}
