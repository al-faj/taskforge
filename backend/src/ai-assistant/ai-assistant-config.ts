export function validateAssistantEnvironment(
  config: Record<string, unknown>,
): string[] {
  const errors: string[] = [];

  for (const name of [
    'AI_ASSISTANT_ENABLED',
    'AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED',
  ]) {
    const value = config[name];

    if (
      value !== undefined &&
      value !== 'true' &&
      value !== 'false'
    ) {
      errors.push(`${name} must be true or false`);
    }
  }

  if (config.AI_ASSISTANT_ENABLED === 'true') {
    const key = config.AI_ASSISTANT_GEMINI_API_KEY;

    if (
      typeof key !== 'string' ||
      !/^[A-Za-z0-9._-]{20,256}$/.test(key)
    ) {
      errors.push(
        'AI assistant requires a valid Gemini credential',
      );
    }

    if (
      config.NODE_ENV === 'production' &&
      config.AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED !== 'true'
    ) {
      errors.push(
        'Production AI assistant requires external processing approval',
      );
    }
  }

  return errors;
}
