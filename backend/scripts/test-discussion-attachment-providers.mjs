import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { DiscussionAttachmentStorage } from '../dist/project-discussions/discussion-attachment-storage.js';
import { scanDiscussionAttachment } from '../dist/project-discussions/discussion-attachment-scanner.js';

const endpoint = new URL(process.env.ATTACHMENT_QA_S3_ENDPOINT);
const bucket = process.env.ATTACHMENT_QA_S3_BUCKET;
const socket = process.env.ATTACHMENT_QA_CLAMD_SOCKET;
assert.equal(endpoint.hostname, '127.0.0.1');
assert.match(bucket, /^taskforge-attachment-qa-[a-f0-9]+$/u);
assert.ok(isAbsolute(socket));

const options = { endpoint: endpoint.href, region: 'us-east-1', forcePathStyle: true, maxAttempts: 1 };
const client = new S3Client({ ...options, credentials: {
  accessKeyId: process.env.ATTACHMENT_QA_S3_KEY,
  secretAccessKey: process.env.ATTACHMENT_QA_S3_SECRET,
} });
const storage = new DiscussionAttachmentStorage(client, bucket);
const bytes = Buffer.from('Synthetic clean TaskForge attachment');
const signature = Buffer.from('TaskForge harmless scanner integration signature');
const key = 'discussion-attachments/' + randomUUID();
let phase = 'scan';

try {
  assert.equal(await scanDiscussionAttachment(bytes, socket), 'clean');
  // The isolated daemon loads this harmless fixture as a local test signature.
  assert.equal(await scanDiscussionAttachment(signature, socket), 'infected');
  assert.equal(await scanDiscussionAttachment(bytes, socket + '.absent'), 'unavailable');
  console.log('PASS real ClamAV clean, harmless signature and unavailable socket');

  phase = 'S3 put';
  const digest = await storage.put(key, bytes);
  phase = 'S3 readback';
  assert.deepEqual(await storage.get(key, bytes.length, digest), bytes);
  phase = 'S3 integrity verification';
  await assert.rejects(storage.get(key, bytes.length, '0'.repeat(64)), /integrity/u);
  await assert.rejects(storage.get(key, bytes.length + 1, digest), /size/u);
  phase = 'S3 conditional write';
  await assert.rejects(storage.put(key, bytes), error => error.$metadata?.httpStatusCode === 412);
  phase = 'S3 anonymous denial';
  const response = await fetch(new URL('/' + bucket + '/' + key, endpoint), {
    signal: AbortSignal.timeout(5000),
  });
  await response.body?.cancel();
  assert.ok([401, 403].includes(response.status));
  console.log('PASS real S3 write/read, checksum and length verification, conditional write and anonymous denial');
  phase = 'cleanup';
  await storage.remove(key);
  await assert.rejects(storage.get(key, bytes.length, digest), error => error.$metadata?.httpStatusCode === 404);
  console.log('PASS real S3 private object removal');
} catch (error) {
  const status = error?.$metadata?.httpStatusCode;
  console.error('Attachment provider check failed during ' + phase + (Number.isInteger(status) ? ' (HTTP ' + status + ')' : ''));
  process.exitCode = 1;
} finally {
  client.destroy();
}
