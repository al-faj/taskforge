import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { createAttachmentIdentity, ATTACHMENT_MAX_BYTES } from './discussion-attachment-policy.js';
import { DiscussionAttachmentStorage } from './discussion-attachment-storage.js';

function fixture() {
  const send = vi.fn();
  const client = { send } as unknown as S3Client;
  const storage = new DiscussionAttachmentStorage(client, 'private-test-bucket');
  const { objectKey } = createAttachmentIdentity();
  const bytes = Buffer.from('test attachment');
  const digest = createHash('sha256').update(bytes).digest('hex');
  return { send, storage, objectKey, bytes, digest };
}

describe('private attachment object storage', () => {
  it('writes only an opaque key with a checksum and no public ACL', async () => {
    const { send, storage, objectKey, bytes, digest } = fixture();
    send.mockResolvedValueOnce({});
    expect(await storage.put(objectKey, bytes)).toBe(digest);
    const command = send.mock.calls[0]![0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'private-test-bucket', Key: objectKey, Body: bytes, ContentLength: bytes.length,
      ContentType: 'application/octet-stream', ContentDisposition: 'attachment',
      CacheControl: 'private, no-store', IfNoneMatch: '*',
      ChecksumSHA256: Buffer.from(digest, 'hex').toString('base64'),
    });
    expect(command.input.ACL).toBeUndefined();
  });
  it('rejects untrusted keys and oversized buffers before contacting storage', async () => {
    const { send, storage, objectKey, bytes } = fixture();
    await expect(storage.put('../bad', bytes)).rejects.toThrow();
    await expect(storage.put(objectKey, Buffer.alloc(ATTACHMENT_MAX_BYTES + 1))).rejects.toThrow();
    await expect(storage.get(objectKey, bytes.length, 'bad')).rejects.toThrow();
    await expect(storage.remove('../bad')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('reads a bounded object and verifies its checksum', async () => {
    const { send, storage, objectKey, bytes, digest } = fixture();
    send.mockResolvedValueOnce({ Body: Readable.from([bytes]), ContentLength: bytes.length });
    expect(await storage.get(objectKey, bytes.length, digest)).toEqual(bytes);
    expect(send.mock.calls[0]![0]).toBeInstanceOf(GetObjectCommand);
  });
  it.each(['short', 'long', 'different', 'wrong-length'])('rejects corrupted storage data: %s', async mode => {
    const { send, storage, objectKey, bytes, digest } = fixture();
    const actual = mode === 'short' ? bytes.subarray(1) : mode === 'long' ? Buffer.concat([bytes, bytes]) : mode === 'different' ? Buffer.alloc(bytes.length, 1) : bytes;
    const stream = Readable.from([actual]);
    send.mockResolvedValueOnce({ Body: stream, ContentLength: mode === 'wrong-length' ? bytes.length + 1 : bytes.length });
    await expect(storage.get(objectKey, bytes.length, digest)).rejects.toThrow();
    expect(stream.destroyed).toBe(true);
  });
  it('deletes only the server-selected opaque object', async () => {
    const { send, storage, objectKey } = fixture();
    send.mockResolvedValueOnce({});
    await storage.remove(objectKey);
    const command = send.mock.calls[0]![0] as DeleteObjectCommand;
    expect(command).toBeInstanceOf(DeleteObjectCommand);
    expect(command.input).toEqual({ Bucket: 'private-test-bucket', Key: objectKey });
  });
});
