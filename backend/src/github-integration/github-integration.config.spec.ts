import { generateKeyPairSync } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { validateEnv } from '../config/env.validation.js';

describe('GitHub integration environment validation', () => {
  const base = {
    DATABASE_URL: 'postgresql://localhost:5432/taskforge',
    DATABASE_URL_UNPOOLED: 'postgresql://localhost:5432/taskforge',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    NODE_ENV: 'test',
  };
  let enabled: Record<string, unknown>;

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
    enabled = {
      ...base,
      GITHUB_INTEGRATION_ENABLED: 'true',
      GITHUB_APP_ID: '123456',
      GITHUB_APP_SLUG: 'taskforge-example',
      GITHUB_APP_CLIENT_ID: 'Iv1.taskforgeclient',
      GITHUB_APP_CLIENT_SECRET: 'c'.repeat(40),
      GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(pem).toString('base64'),
      GITHUB_WEBHOOK_SECRET: 'w'.repeat(40),
      GITHUB_CONNECTION_SECRET: 's'.repeat(40),
      GITHUB_OAUTH_CALLBACK_URL: 'http://localhost:5173/github/callback',
    };
  });

  it('is disabled by default and accepts explicit false without credentials', () => {
    expect(validateEnv(base)).toEqual(base);
    expect(
      validateEnv({ ...base, GITHUB_INTEGRATION_ENABLED: 'false' }),
    ).toBeTruthy();
  });

  it('accepts a complete enabled configuration', () => {
    expect(validateEnv(enabled)).toEqual(enabled);
  });

  it.each(['TRUE', '1', 'yes', ''])(
    'rejects a non-exact enable flag: %s',
    (value) => {
      expect(() =>
        validateEnv({ ...base, GITHUB_INTEGRATION_ENABLED: value }),
      ).toThrow(/GITHUB_INTEGRATION_ENABLED must be true or false/);
    },
  );

  it('fails closed with all required credential errors when enabled', () => {
    expect(() =>
      validateEnv({ ...base, GITHUB_INTEGRATION_ENABLED: 'true' }),
    ).toThrow(
      /GITHUB_APP_ID[\s\S]*GITHUB_APP_SLUG[\s\S]*GITHUB_APP_CLIENT_ID[\s\S]*GITHUB_APP_CLIENT_SECRET[\s\S]*GITHUB_WEBHOOK_SECRET[\s\S]*GITHUB_CONNECTION_SECRET[\s\S]*GITHUB_OAUTH_CALLBACK_URL[\s\S]*GITHUB_APP_PRIVATE_KEY_BASE64/,
    );
  });

  it('rejects a malformed private key without exposing its value', () => {
    const invalidValue = Buffer.from('not-a-private-key').toString('base64');
    expect(() =>
      validateEnv({ ...enabled, GITHUB_APP_PRIVATE_KEY_BASE64: invalidValue }),
    ).toThrow(/2048-bit or stronger RSA key/);

    try {
      validateEnv({ ...enabled, GITHUB_APP_PRIVATE_KEY_BASE64: invalidValue });
    } catch (error) {
      expect(String(error)).not.toContain(invalidValue);
    }
  });

  it('rejects reused or weak secrets', () => {
    expect(() =>
      validateEnv({
        ...enabled,
        GITHUB_WEBHOOK_SECRET: enabled.GITHUB_APP_CLIENT_SECRET,
      }),
    ).toThrow(/client and webhook secrets must be different/);
    expect(() =>
      validateEnv({ ...enabled, GITHUB_WEBHOOK_SECRET: 'short' }),
    ).toThrow(/GITHUB_WEBHOOK_SECRET must be 32-256 bytes/);
  });

  it('requires an exact safe callback URL', () => {
    for (const callback of [
      'http://example.com/github/callback',
      'https://user:password@example.com/github/callback',
      'https://example.com/github/callback?next=evil',
      'https://example.com/github/callback#token',
    ]) {
      expect(() =>
        validateEnv({ ...enabled, GITHUB_OAUTH_CALLBACK_URL: callback }),
      ).toThrow(/GITHUB_OAUTH_CALLBACK_URL/);
    }
  });
});
