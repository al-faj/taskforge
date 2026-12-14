import { describe, expect, it } from 'vitest';
import {
  validateAssistantEnvironment,
} from './ai-assistant-config.js';

const key = 'synthetic_credential_only_for_tests';

describe('AI assistant environment security', () => {
  it('permits existing deployments with assistant disabled', () => {
    expect(validateAssistantEnvironment({
      NODE_ENV: 'production',
    })).toEqual([]);
  });

  it.each(['TRUE', '1', true, 1, 'invalid'])(
    'rejects malformed feature flag %s',
    value => {
      expect(validateAssistantEnvironment({
        AI_ASSISTANT_ENABLED: value,
      })).not.toHaveLength(0);
    },
  );

  it('rejects missing credentials when enabled', () => {
    expect(validateAssistantEnvironment({
      AI_ASSISTANT_ENABLED: 'true',
    })).not.toHaveLength(0);
  });

  it('does not expose invalid credential contents', () => {
    const invalid = 'PRIVATE-CREDENTIAL\nINVALID';

    const errors = validateAssistantEnvironment({
      AI_ASSISTANT_ENABLED: 'true',
      AI_ASSISTANT_GEMINI_API_KEY: invalid,
    });

    expect(errors).not.toHaveLength(0);
    expect(JSON.stringify(errors)).not.toContain(invalid);
  });

  it('requires production processing approval', () => {
    expect(validateAssistantEnvironment({
      NODE_ENV: 'production',
      AI_ASSISTANT_ENABLED: 'true',
      AI_ASSISTANT_GEMINI_API_KEY: key,
    })).not.toHaveLength(0);
  });

  it('accepts approved production configuration', () => {
    expect(validateAssistantEnvironment({
      NODE_ENV: 'production',
      AI_ASSISTANT_ENABLED: 'true',
      AI_ASSISTANT_GEMINI_API_KEY: key,
      AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED: 'true',
    })).toEqual([]);
  });
});
