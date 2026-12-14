import { createHmac, timingSafeEqual } from 'node:crypto';

const SHA256_SIGNATURE = /^sha256=([0-9a-f]{64})$/;

export function verifyGitHubWebhookSignature(
  rawBody: Buffer,
  signatureHeader: unknown,
  secret: string | Buffer,
): boolean {
  if (!Buffer.isBuffer(rawBody)) {
    throw new TypeError(
      'GitHub webhook verification requires the raw request body as a Buffer',
    );
  }

  const secretBytes = Buffer.isBuffer(secret)
    ? Buffer.from(secret)
    : typeof secret === 'string'
      ? Buffer.from(secret, 'utf8')
      : Buffer.alloc(0);

  if (secretBytes.length === 0) {
    throw new TypeError('GitHub webhook secret must not be empty');
  }

  if (typeof signatureHeader !== 'string') {
    return false;
  }

  const match = SHA256_SIGNATURE.exec(signatureHeader);
  if (!match) {
    return false;
  }

  const supplied = Buffer.from(match[1]!, 'hex');
  const expected = createHmac('sha256', secretBytes).update(rawBody).digest();
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}
