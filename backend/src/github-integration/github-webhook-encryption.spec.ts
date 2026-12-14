import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  encryptGitHubPayload,
  decryptGitHubPayload,
} from './github-webhook-encryption.js';

describe('GitHub webhook envelope encryption', () => {
  const key = randomBytes(32);

  const context = {
    organizationId: 'organization-a',
    deliveryId: 'delivery-a',
    eventName: 'push',
  };

  const raw = Buffer.from(
    '{"repository":"private","message":"synthetic-secret"}',
  );

  function seal() {
    return encryptGitHubPayload(raw, key, 'key-v1', context);
  }

  it('restores exact original payload bytes', () => {
    expect(
      decryptGitHubPayload(seal(), key, context),
    ).toEqual(raw);
  });

  it('generates different encrypted payloads', () => {
    const first = seal();
    const second = seal();

    expect(first.payload.ciphertext)
      .not.toEqual(second.payload.ciphertext);

    expect(first.wrappedKey.ciphertext)
      .not.toEqual(second.wrappedKey.ciphertext);
  });

  it('does not retain plaintext in ciphertext', () => {
    expect(seal().payload.ciphertext.includes(raw))
      .toBe(false);
  });

  it('rejects an incorrect master key', () => {
    expect(() =>
      decryptGitHubPayload(seal(), randomBytes(32), context),
    ).toThrow('GitHub payload decryption failed');
  });

  it.each([
    ['organizationId', 'organization-b'],
    ['deliveryId', 'delivery-b'],
    ['eventName', 'pull_request'],
  ])('rejects modified associated data: %s', (field, value) => {
    expect(() =>
      decryptGitHubPayload(seal(), key, {
        ...context,
        [field]: value,
      }),
    ).toThrow('GitHub payload decryption failed');
  });

  it('rejects tampered payload ciphertext', () => {
    const encrypted = seal();

    encrypted.payload.ciphertext[0] =
      encrypted.payload.ciphertext[0]! ^ 1;

    expect(() =>
      decryptGitHubPayload(encrypted, key, context),
    ).toThrow('GitHub payload decryption failed');
  });

  it('rejects tampered wrapped data keys', () => {
    const encrypted = seal();

    encrypted.wrappedKey.ciphertext[0] =
      encrypted.wrappedKey.ciphertext[0]! ^ 1;

    expect(() =>
      decryptGitHubPayload(encrypted, key, context),
    ).toThrow('GitHub payload decryption failed');
  });

  it('rejects authentication tag tampering', () => {
    const encrypted = seal();
    encrypted.payload.tag = randomBytes(16);

    expect(() =>
      decryptGitHubPayload(encrypted, key, context),
    ).toThrow('GitHub payload decryption failed');
  });

  it('rejects modified key identifiers', () => {
    const encrypted = seal();
    encrypted.keyId = 'key-v2';

    expect(() =>
      decryptGitHubPayload(encrypted, key, context),
    ).toThrow('GitHub payload decryption failed');
  });

  it('rejects invalid master key lengths', () => {
    expect(() =>
      encryptGitHubPayload(
        raw, randomBytes(16), 'key-v1', context,
      ),
    ).toThrow('Invalid GitHub encryption configuration');
  });
});
