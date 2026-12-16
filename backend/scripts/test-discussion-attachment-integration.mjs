import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { DiscussionAttachmentAdmission, ATTACHMENT_ADMISSION_LUA } from '../dist/project-discussions/discussion-attachment-admission.js';
import { DiscussionAttachmentCleanup } from '../dist/project-discussions/discussion-attachment-cleanup.js';
import { DiscussionAttachmentStage, ATTACHMENT_STORAGE_LIMITS } from '../dist/project-discussions/discussion-attachment-stage.js';

const database = new URL(process.env.ATTACHMENT_QA_DATABASE_URL);
const redis = new URL(process.env.ATTACHMENT_QA_REDIS_URL);
assert.equal(database.hostname, '127.0.0.1');
assert.match(database.pathname, /^\/taskforge_attachment_qa_[a-f0-9]+$/u);
assert.equal(redis.hostname, '127.0.0.1');
assert.equal(redis.pathname, '/14', 'Use the isolated Redis logical database');
const db = new PrismaClient({ datasourceUrl: database.href });
const secondDb = new PrismaClient({ datasourceUrl: database.href });
const options = { connectTimeout: 1000, commandTimeout: 1000, maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false };
const first = new Redis(redis.href, options);
const second = new Redis(redis.href, options);
first.on('error', () => undefined);
second.on('error', () => undefined);
let phase = 'isolation checks';

try {
  assert.equal(await first.dbsize(), 0, 'Redis test database must be empty');
  assert.equal(await db.organization.count(), 0, 'PostgreSQL test database must be empty');

  phase = 'Redis concurrency, expiry and ownership';
  const firstAdmission = new DiscussionAttachmentAdmission(first);
  const secondAdmission = new DiscussionAttachmentAdmission(second);
  const users = Array.from({ length: 3 }, randomUUID);
  const leases = await Promise.all([
    firstAdmission.acquire('upload', users[0]),
    secondAdmission.acquire('upload', users[0]),
    secondAdmission.acquire('upload', users[1]),
  ]);
  assert.equal(leases.slice(0, 2).filter(Boolean).length, 1);
  assert.ok(leases[2]);
  assert.equal(await firstAdmission.acquire('upload', users[2]), null);
  const owner = leases[0] ?? leases[1];
  await owner.release();
  const replacement = await secondAdmission.acquire('upload', users[0]);
  assert.ok(replacement);
  await owner.release();
  assert.equal(await firstAdmission.acquire('upload', users[0]), null);
  await replacement.release();
  await leases[2].release();

  // Seed a logically expired lease using Redis time, without waiting five minutes.
  const activeKey = 'taskforge:attachments:{admission-v1}:upload:active';
  const [seconds] = await first.time();
  await first.zadd(activeKey, Number(seconds) * 1000 - 1, users[0] + ':' + randomUUID());
  const recovered = await secondAdmission.acquire('upload', users[0]);
  assert.ok(recovered);
  await recovered.release();
  const rateUser = randomUUID();
  for (let index = 0; index < 10; index++) {
    const lease = await firstAdmission.acquire('upload', rateUser);
    assert.ok(lease);
    await lease.release();
  }
  assert.equal(await secondAdmission.acquire('upload', rateUser), null);
  // Exercise the rolling window against actual Redis without changing its clock.
  const rateKey = 'taskforge:attachments:{admission-v1}:upload:rate:' + rateUser;
  await first.zadd(rateKey, 1, 'expired-rate-entry');
  assert.equal(await first.eval(ATTACHMENT_ADMISSION_LUA, 2, activeKey, rateKey, rateUser, rateUser + ':' + randomUUID(), 300_000, 10), 0);
  assert.equal(await first.zscore(rateKey, 'expired-rate-entry'), null);
  first.disconnect();
  await assert.rejects(firstAdmission.acquire('download', users[0]));
  console.log('PASS Redis shared and per-user concurrency, ownership, expiry, rolling rate window and unavailable connection');

  phase = 'PostgreSQL quota boundary';
  const organization = await db.organization.create({ data: { name: 'Attachment fixture', slug: randomUUID() } });
  const members = await Promise.all(users.map(id => db.user.create({
    data: { id, name: 'Synthetic user', email: id + '@fixture.invalid', passwordHash: 'synthetic-not-used' },
  })));
  await db.organizationMember.createMany({ data: members.slice(0, 2).map(user => ({
    userId: user.id, organizationId: organization.id, role: 'ADMIN',
  })) });
  const project = await db.project.create({ data: { organizationId: organization.id, name: 'Synthetic project', createdById: users[0] } });
  const scope = { organizationId: organization.id, projectId: project.id, kind: 'GENERAL' };
  const session = userId => ({ userId, authVersion: 0, expiresAt: Date.now() + 120_000 });
  const fixture = (uploaderId, expiresAt) => {
    const id = randomUUID();
    return { ...scope, id, uploaderId, expiresAt, objectKey: 'discussion-attachments/' + id,
      fileName: 'fixture.txt', contentType: 'text/plain', sizeBytes: 1 };
  };
  await db.discussionAttachment.createMany({ data: Array.from({ length: ATTACHMENT_STORAGE_LIMITS.organizationFiles - 1 },
    () => fixture(users[2], new Date(Date.now() + 60_000))) });
  const digest = 'a'.repeat(64);
  const stage = client => new DiscussionAttachmentStage(client, { put: async () => digest }, async () => 'clean');
  const upload = (client, userId) => stage(client).stage(session(userId), scope, 'fixture.txt', 'text/plain', Buffer.from('synthetic'));
  const results = await Promise.allSettled([upload(db, users[0]), upload(secondDb, users[1])]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.getStatus(), 429);
  assert.equal(await db.discussionAttachment.count(), ATTACHMENT_STORAGE_LIMITS.organizationFiles);
  await assert.rejects(upload(db, users[2]), error => error.getStatus() === 403);
  console.log('PASS PostgreSQL concurrent quota reservation and unauthorized staging rejection');

  phase = 'PostgreSQL concurrent cleanup';
  const expired = fixture(users[2], new Date(Date.now() - 600_000));
  await db.discussionAttachment.create({ data: expired });
  const calls = [];
  const storage = { remove: async key => { calls.push(key); } };
  const counts = await Promise.all([new DiscussionAttachmentCleanup(db, storage).sweep(),
    new DiscussionAttachmentCleanup(secondDb, storage).sweep()]);
  assert.equal(counts[0] + counts[1], 1);
  assert.deepEqual(calls, [expired.objectKey]);
  assert.equal(await db.discussionAttachment.findUnique({ where: { id: expired.id } }), null);
  console.log('PASS PostgreSQL concurrent expiration cleanup claims the object once');
} catch {
  console.error('Attachment integration failed during ' + phase);
  process.exitCode = 1;
} finally {
  first.disconnect();
  second.disconnect();
  await Promise.all([db.$disconnect(), secondDb.$disconnect()]);
}
