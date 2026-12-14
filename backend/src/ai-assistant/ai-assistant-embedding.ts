export interface AssistantEmbeddingProvider {
  readonly model: string;

  embed(
    contents: readonly string[],
    purpose: 'document' | 'query',
  ): Promise<unknown[]>;
}

export function validateEmbeddingModel(model: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(model)) {
    throw new Error('Invalid embedding model');
  }

  return model;
}
