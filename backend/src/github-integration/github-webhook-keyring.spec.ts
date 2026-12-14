import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  parseGitHubWebhookKeyring,
  validateGitHubWebhookEnvironment,
  sealGitHubWebhook,
  openGitHubWebhook,
  MAX_WEBHOOK_BYTES,
} from './github-webhook-keyring.js';

describe('GitHub webhook key rotation', () => {
  const first = randomBytes(32).toString('base64');
  const second = randomBytes(32).toString('base64');

  const keys = JSON.stringify([
    ['v1', first],
    ['v2', second],
  ]);

  const context = {
    organizationId: 'tenant-a',
    deliveryId: 'delivery-a',
    eventName: 'push',
  };

  const raw = Buffer.from('synthetic private payload');

  it.each(['raw text', [1, 2], { length: 2 }, new Uint8Array([1, 2]), null].map(input => ({ input })))('rejects non-Buffer plaintext before encryption', ({ input }) => {
    const ring = parseGitHubWebhookKeyring('v1', keys);
    expect(() => sealGitHubWebhook(input, ring, context)).toThrow('Invalid GitHub webhook payload size');
  });

  it('defaults to disabled', () => {
    expect(validateGitHubWebhookEnvironment({})).toEqual([]);
  });

  it('rejects webhook enablement without integration', () => {
    expect(validateGitHubWebhookEnvironment({
      GITHUB_WEBHOOK_ENABLED: 'true',
    })).not.toEqual([]);
  });

  it('requires keys when enabled', () => {
    expect(validateGitHubWebhookEnvironment({
      GITHUB_WEBHOOK_ENABLED: 'true',
      GITHUB_INTEGRATION_ENABLED: 'true',
    })).not.toEqual([]);
  });

  it('accepts valid enabled configuration', () => {
    expect(validateGitHubWebhookEnvironment({
      GITHUB_WEBHOOK_ENABLED: 'true',
      GITHUB_INTEGRATION_ENABLED: 'true',
      GITHUB_WEBHOOK_ACTIVE_KEY_ID: 'v2',
      GITHUB_WEBHOOK_ENCRYPTION_KEYS: keys,
    })).toEqual([]);
  });

  it('rejects an unknown active key', () => {
    expect(() => parseGitHubWebhookKeyring('v3', keys))
      .toThrow();
  });

  it('rejects duplicate key identifiers', () => {
    expect(() => parseGitHubWebhookKeyring(
      'v1',
      JSON.stringify([['v1', first], ['v1', second]]),
    )).toThrow();
  });

  it('rejects reuse of identical key material', () => {
    expect(() => parseGitHubWebhookKeyring(
      'v1',
      JSON.stringify([['v1', first], ['v2', first]]),
    )).toThrow();
  });

  it('rejects invalid key encoding', () => {
    expect(() => parseGitHubWebhookKeyring(
      'v1',
      JSON.stringify([['v1', 'invalid']]),
    )).toThrow();
  });

  it('uses the active key for new payloads', () => {
    const ring = parseGitHubWebhookKeyring('v2', keys);

    expect(sealGitHubWebhook(raw, ring, context).keyId)
      .toBe('v2');
  });

  it('decrypts older payloads after key rotation', () => {
    const old = parseGitHubWebhookKeyring('v1', keys);
    const rotated = parseGitHubWebhookKeyring('v2', keys);

    const sealed = sealGitHubWebhook(raw, old, context);

    expect(openGitHubWebhook(
      sealed.bytes, sealed.keyId, rotated, context,
    )).toEqual(raw);
  });

  it('rejects ciphertext tampering', () => {
    const ring = parseGitHubWebhookKeyring('v1', keys);
    const sealed = sealGitHubWebhook(raw, ring, context);

    sealed.bytes[100] = sealed.bytes[100]! ^ 1;

    expect(() => openGitHubWebhook(
      sealed.bytes, sealed.keyId, ring, context,
    )).toThrow();
  });

  it('rejects cross-tenant decryption', () => {
    const ring = parseGitHubWebhookKeyring('v1', keys);
    const sealed = sealGitHubWebhook(raw, ring, context);

    expect(() => openGitHubWebhook(
      sealed.bytes, sealed.keyId, ring,
      { ...context, organizationId: 'tenant-b' },
    )).toThrow();
  });

  it('rejects oversized payloads', () => {
    const ring = parseGitHubWebhookKeyring('v1', keys);

    expect(() => sealGitHubWebhook(
      Buffer.alloc(MAX_WEBHOOK_BYTES + 1), ring, context,
    )).toThrow();
  });

  it('rejects truncated envelopes', () => {
    const ring = parseGitHubWebhookKeyring('v1', keys);

    expect(() => openGitHubWebhook(
      Buffer.alloc(50), 'v1', ring, context,
    )).toThrow();
  });
});
