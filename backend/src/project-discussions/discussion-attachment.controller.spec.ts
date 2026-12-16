import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { NotFoundException, type INestApplication } from '@nestjs/common';
import express from 'express';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service.js';
import { DiscussionAttachmentController } from './discussion-attachment.controller.js';
import { DiscussionAttachmentHttpRuntime } from './discussion-attachment-http.runtime.js';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const PROJECT = '33333333-3333-4333-8333-333333333333';
const FILE = '44444444-4444-4444-8444-444444444444';
const URL = `/discussion-attachments/${ORG}/${PROJECT}`;
const jwt = new JwtService({ secret: 'synthetic-attachment-test-secret-not-for-production' });
const prisma = { user: { findUnique: vi.fn() } };
const stage = vi.fn();
const read = vi.fn();
const list = vi.fn();
const requireEnabled = vi.fn();
const acquire = vi.fn();
const release = vi.fn();
const metadata = (value: unknown = { fileName: 'notes.txt', contentType: 'text/plain', kind: 'GENERAL' }) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('discussion attachment HTTP transport', () => {
  let app: INestApplication;
  let token: string;
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [DiscussionAttachmentController], providers: [
      { provide: JwtService, useValue: jwt }, { provide: PrismaService, useValue: prisma },
      { provide: DiscussionAttachmentHttpRuntime, useValue: { requireEnabled } },
    ] }).compile();
    app = module.createNestApplication({ bodyParser: false });
    app.use(express.json({ limit: '1mb' }));
    await app.init();
    token = await jwt.signAsync({ sub: USER, av: 4 }, { algorithm: 'HS256', expiresIn: '5m' });
  });
  beforeEach(() => {
    vi.resetAllMocks();
    acquire.mockResolvedValue({ release });
    release.mockResolvedValue(undefined);
    requireEnabled.mockReturnValue({
      stage: { stage },
      reader: { read },
      metadata: { list },
      admission: { acquire },
    });
    prisma.user.findUnique.mockResolvedValue({ authVersion: 4 });
    stage.mockResolvedValue({ id: FILE, fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, expiresAt: new Date() });
    read.mockResolvedValue({ fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, bytes: Buffer.from('notes') });
  });
  afterAll(async () => { await app.close(); });
  const post = () => request(app.getHttpServer()).post(URL).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream');
  const get = () => request(app.getHttpServer()).get(`${URL}/${FILE}`).set('Authorization', `Bearer ${token}`);

  it('rejects uploads when distributed capacity is exhausted', async () => {
    acquire.mockResolvedValue(null);
    await post().set('x-attachment-metadata', metadata())
      .send(Buffer.from('notes')).expect(429);
    expect(stage).not.toHaveBeenCalled();
  });

  it('fails closed when upload admission is unavailable', async () => {
    acquire.mockRejectedValue(new Error('Redis unavailable'));
    await post().set('x-attachment-metadata', metadata())
      .send(Buffer.from('notes')).expect(503);
    expect(stage).not.toHaveBeenCalled();
  });

  it('rejects downloads when distributed capacity is exhausted', async () => {
    acquire.mockResolvedValue(null);
    await get().expect(429);
    expect(read).not.toHaveBeenCalled();
  });

  it('fails closed when download admission is unavailable', async () => {
    acquire.mockRejectedValue(new Error('Redis unavailable'));
    await get().expect(503);
    expect(read).not.toHaveBeenCalled();
  });

  it('releases upload admission after completion', async () => {
    await post().set('x-attachment-metadata', metadata())
      .send(Buffer.from('notes')).expect(201);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases download admission after completion', async () => {
    await get().expect(200);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('returns 404 when disabled without contacting storage or auth', async () => {
    requireEnabled.mockImplementation(() => { throw new NotFoundException('Attachment not found'); });
    await post().set('x-attachment-metadata', metadata()).send(Buffer.from('notes')).expect(404);
    expect(stage).not.toHaveBeenCalled(); expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
  it('requires a bearer token before staging', async () => {
    await request(app.getHttpServer()).post(URL).set('Content-Type', 'application/octet-stream').set('x-attachment-metadata', metadata()).send(Buffer.from('notes')).expect(401);
    expect(stage).not.toHaveBeenCalled();
  });
  it('rejects a revoked session', async () => {
    prisma.user.findUnique.mockResolvedValue({ authVersion: 5 });
    await get().expect(401); expect(read).not.toHaveBeenCalled();
  });
  it('rejects extra metadata fields including a caller-provided storage key', async () => {
    await post().set('x-attachment-metadata', metadata({ fileName: 'notes.txt', contentType: 'text/plain', kind: 'GENERAL', objectKey: 'other' })).send(Buffer.from('notes')).expect(400);
    expect(stage).not.toHaveBeenCalled();
  });
  it('rejects encoded uploads', async () => {
    await post().set('Content-Encoding', 'gzip').set('x-attachment-metadata', metadata()).send(Buffer.from('notes')).expect(415);
    expect(stage).not.toHaveBeenCalled();
  });
  it('rejects unsupported transport content type', async () => {
    await post().set('Content-Type', 'text/plain').set('x-attachment-metadata', metadata()).send('notes').expect(415);
    expect(stage).not.toHaveBeenCalled();
  });
  it('requires task scope for a task attachment', async () => {
    await post().set('x-attachment-metadata', metadata({ fileName: 'notes.txt', contentType: 'text/plain', kind: 'TASK' })).send(Buffer.from('notes')).expect(400);
    expect(stage).not.toHaveBeenCalled();
  });
  it('passes authenticated identity, trusted scope and raw bytes to staging', async () => {
    const res = await post().set('x-attachment-metadata', metadata()).send(Buffer.from('notes')).expect(201);
    expect(res.body.id).toBe(FILE); expect(res.headers['cache-control']).toContain('no-store');
    expect(stage).toHaveBeenCalledWith(expect.objectContaining({ userId: USER, authVersion: 4 }), { organizationId: ORG, projectId: PROJECT, kind: 'GENERAL' }, 'notes.txt', 'text/plain', Buffer.from('notes'));
  });
  it('rejects malformed attachment IDs before reading storage', async () => {
    await request(app.getHttpServer()).get(`${URL}/invalid`).set('Authorization', `Bearer ${token}`).expect(404);
    expect(read).not.toHaveBeenCalled();
  });
  it('returns a private forced download using the authorized reader', async () => {
    const res = await get().expect(200);
    expect(res.headers['content-type']).toContain('application/octet-stream');
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''notes.txt");
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body).toEqual(Buffer.from('notes'));
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ userId: USER, authVersion: 4 }), ORG, PROJECT, FILE);
  });
  it('returns authenticated metadata without invoking binary download', async () => {
    list.mockResolvedValueOnce([{ id: FILE, parentId: FILE, fileName: 'notes.txt', contentType: 'text/plain', sizeBytes: 5, slot: 1 }]);
    const res = await request(app.getHttpServer()).get(`${URL}/metadata`).query({ kind: 'GENERAL', parentIds: FILE }).set('Authorization', `Bearer ${token}`).expect(200);
    expect(res.body.items[0].id).toBe(FILE); expect(res.headers['cache-control']).toContain('no-store');
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ userId: USER, authVersion: 4 }), ORG, PROJECT, 'GENERAL', FILE);
    expect(read).not.toHaveBeenCalled();
  });
  it('does not return bytes for a denied download', async () => {
    read.mockRejectedValue(new NotFoundException('Attachment not found'));
    await get().expect(404);
  });
});
