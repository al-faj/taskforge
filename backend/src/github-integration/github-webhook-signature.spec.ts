import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyGitHubWebhookSignature } from './github-webhook-signature.js';

const SECRET = 'independent-webhook-secret-with-entropy';
const RAW_BODY = Buffer.from('{\n  "zen": "Keep it logically awesome."\n}\n');

function signature(body: Buffer, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('verifyGitHubWebhookSignature', () => {
  it('accepts the exact raw bytes with a valid sha256 signature', () => {
    expect(
      verifyGitHubWebhookSignature(RAW_BODY, signature(RAW_BODY), SECRET),
    ).toBe(true);
  });

  it('rejects tampered or reserialized request bodies', () => {
    const signed = signature(RAW_BODY);
    const reserialized = Buffer.from(
      JSON.stringify(JSON.parse(RAW_BODY.toString('utf8'))),
    );

    expect(verifyGitHubWebhookSignature(reserialized, signed, SECRET)).toBe(
      false,
    );
    expect(
      verifyGitHubWebhookSignature(
        Buffer.from(`${RAW_BODY.toString('utf8')} `),
        signed,
        SECRET,
      ),
    ).toBe(false);
  });

  it.each([
    undefined,
    null,
    ['sha256=duplicate'],
    'sha1=0123456789abcdef0123456789abcdef01234567',
    `sha256=${'A'.repeat(64)}`,
    `sha256=${'0'.repeat(63)}`,
    ` sha256=${'0'.repeat(64)}`,
  ])('rejects a missing or malformed signature header: %j', (header) => {
    expect(verifyGitHubWebhookSignature(RAW_BODY, header, SECRET)).toBe(false);
  });

  it('rejects a signature produced with another secret', () => {
    expect(
      verifyGitHubWebhookSignature(
        RAW_BODY,
        signature(RAW_BODY, 'different-secret'),
        SECRET,
      ),
    ).toBe(false);
  });

  it('requires a raw Buffer and a non-empty secret', () => {
    expect(() =>
      verifyGitHubWebhookSignature(
        RAW_BODY.toString('utf8') as unknown as Buffer,
        signature(RAW_BODY),
        SECRET,
      ),
    ).toThrow(/raw request body as a Buffer/);
    expect(() =>
      verifyGitHubWebhookSignature(RAW_BODY, signature(RAW_BODY), ''),
    ).toThrow(/must not be empty/);
  });
});
