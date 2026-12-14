import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ATTACHMENT_MAX_BYTES } from './discussion-attachment-policy.js';

const KEY_PATTERN = /^discussion-attachments\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const TIMEOUT_MS = 15_000;

function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key)) throw new Error('Invalid attachment storage key');
}

function assertSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 1 || size > ATTACHMENT_MAX_BYTES) {
    throw new Error('Invalid attachment size');
  }
}

/** Internal storage adapter only; callers must authorize and scan before invoking put. */
export class DiscussionAttachmentStorage {
  constructor(private readonly client: S3Client, private readonly bucket: string) {
    if (!bucket || bucket !== bucket.trim()) throw new Error('Invalid attachment bucket');
  }

  async put(key: string, bytes: Buffer): Promise<string> {
    assertKey(key);
    assertSize(bytes.length);
    const body = Buffer.from(bytes);
    const digest = createHash('sha256').update(body).digest();
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: body, ContentLength: body.length,
      ContentType: 'application/octet-stream', ContentDisposition: 'attachment',
      CacheControl: 'private, no-store', IfNoneMatch: '*',
      ChecksumSHA256: digest.toString('base64'),
    }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    return digest.toString('hex');
  }

  /** Buffer at most 10 MiB and verify exact size and hash before a caller may serve it. */
  async get(key: string, size: number, sha256: string): Promise<Buffer> {
    assertKey(key);
    assertSize(size);
    if (!DIGEST_PATTERN.test(sha256)) throw new Error('Invalid attachment digest');
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const result = await this.client.send(new GetObjectCommand({
      Bucket: this.bucket, Key: key,
    }), { abortSignal: signal });
    const stream = result.Body;
    if (!(stream instanceof Readable)) throw new Error('Invalid attachment storage body');
    const abort = () => { stream.destroy(new Error('Attachment read timed out')); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted || result.ContentLength !== size) throw new Error('Invalid attachment storage size');
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of stream as AsyncIterable<unknown>) {
        if (!Buffer.isBuffer(chunk)) throw new Error('Invalid attachment storage chunk');
        total += chunk.length;
        if (total > size) throw new Error('Invalid attachment storage size');
        chunks.push(chunk);
      }
      if (signal.aborted || total !== size) throw new Error('Invalid attachment storage size');
      const bytes = Buffer.concat(chunks, total);
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
        throw new Error('Attachment integrity check failed');
      }
      return bytes;
    } finally {
      signal.removeEventListener('abort', abort);
      stream.destroy();
    }
  }

  async remove(key: string): Promise<void> {
    assertKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }), {
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }
}
