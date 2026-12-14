import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import express from 'express';
import request from 'supertest';
import { request as httpRequest } from 'node:http';
import sharp from 'sharp';
import { PrismaService } from '../prisma/prisma.service.js';
import { AvatarController } from './avatar.controller.js';
import { AvatarService } from './avatar.service.js';
import { AVATAR_UPLOAD_MAX_BYTES } from './avatar-image.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const URL = '/account/avatar';

const jwt = new JwtService({
  secret: 'synthetic-avatar-test-secret-not-for-production',
});

const prisma = {
  user: {
    findUnique: vi.fn(),
  },
};

const avatars = {
  upload: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
};

describe('authenticated avatar HTTP transport', () => {
  let app: INestApplication;
  let token: string;
  let png: Buffer;
  let webp: Buffer;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AvatarController],
      providers: [
        { provide: JwtService, useValue: jwt },
        { provide: PrismaService, useValue: prisma },
        { provide: AvatarService, useValue: avatars },
      ],
    }).compile();

    app = module.createNestApplication({
      bodyParser: false,
    });

    app.use(express.json({ limit: '1mb' }));
    await app.listen(0, '127.0.0.1');

    token = await jwt.signAsync({
      sub: USER,
      av: 4,
    }, {
      algorithm: 'HS256',
      expiresIn: '5m',
    });

    png = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 3,
        background: '#667788',
      },
    }).png().toBuffer();

    webp = await sharp(png).webp().toBuffer();
  });

  beforeEach(() => {
    vi.resetAllMocks();

    prisma.user.findUnique.mockResolvedValue({
      authVersion: 4,
    });

    avatars.upload.mockResolvedValue({
      avatarVersion: OTHER,
    });

    avatars.remove.mockResolvedValue({
      avatarVersion: null,
    });

    avatars.read.mockResolvedValue(webp);
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires authentication before upload', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Content-Type', 'image/png')
      .send(png)
      .expect(401);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('rejects invalid bearer tokens', async () => {
    await request(app.getHttpServer())
      .get(URL + '/' + USER)
      .set('Authorization', 'Bearer invalid-token')
      .expect(401);

    expect(avatars.read).not.toHaveBeenCalled();
  });

  it('rejects revoked sessions', async () => {
    prisma.user.findUnique.mockResolvedValue({
      authVersion: 5,
    });

    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .send(png)
      .expect(401);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('accepts raw image bytes for the authenticated user', async () => {
    const result = await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .send(png)
      .expect(200);

    expect(result.body).toEqual({
      avatarVersion: OTHER,
    });

    expect(avatars.upload).toHaveBeenCalledWith(
      USER,
      4,
      png,
      'image/png',
    );
  });

  it('rejects unsupported image types', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/svg+xml')
      .send(Buffer.from('<svg/>'))
      .expect(415);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('rejects compressed HTTP request bodies', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .set('Content-Encoding', 'gzip')
      .send(png)
      .expect(415);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('rejects an oversized image before processing', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .send(Buffer.alloc(AVATAR_UPLOAD_MAX_BYTES + 1))
      .expect(413);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('rejects an empty upload before processing', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .set('Content-Length', '0')
      .expect(400);

    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('rejects chunked uploads without a declared length', async () => {
    const url = new globalThis.URL(URL, await app.getUrl());
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'image/png',
          'Transfer-Encoding': 'chunked',
        },
      }, res => {
        res.resume();
        res.once('end', () => resolve(res.statusCode));
        res.once('error', reject);
      });
      req.once('error', reject);
      req.setTimeout(5_000, () => req.destroy(new Error('QA request timed out')));
      req.end(png);
    });
    expect(status).toBe(411);
    expect(avatars.upload).not.toHaveBeenCalled();
  });

  it('closes an incomplete authenticated upload and releases its slot', async () => {
    const url = new globalThis.URL(URL, await app.getUrl());
    const started = Date.now();
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'image/png',
          'Content-Length': String(png.length),
        },
      }, res => {
        res.resume();
        reject(new Error('Incomplete upload unexpectedly returned HTTP ' + res.statusCode));
        req.destroy();
      });
      req.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ECONNRESET') resolve();
        else reject(error);
      });
      req.setTimeout(35_000, () => req.destroy(new Error('Upload deadline not enforced')));
      req.write(png.subarray(0, 1));
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(29_000);
    expect(avatars.upload).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .post(URL)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'image/png')
      .send(png)
      .expect(200);
    expect(avatars.upload).toHaveBeenCalledTimes(1);
  }, 40_000);

  it('returns a private WebP response', async () => {
    const result = await request(app.getHttpServer())
      .get(URL + '/' + OTHER)
      .set('Authorization', 'Bearer ' + token)
      .expect(200)
      .expect('Content-Type', 'image/webp');

    expect(result.headers['cache-control'])
      .toContain('no-store');

    expect(result.headers['x-content-type-options'])
      .toBe('nosniff');

    expect(avatars.read).toHaveBeenCalledWith(USER, OTHER);
  });

  it('does not expose inaccessible or missing photos', async () => {
    avatars.read.mockResolvedValue(null);

    await request(app.getHttpServer())
      .get(URL + '/' + OTHER)
      .set('Authorization', 'Bearer ' + token)
      .expect(404);
  });

  it('rejects an invalid target identifier', async () => {
    await request(app.getHttpServer())
      .get(URL + '/invalid-id')
      .set('Authorization', 'Bearer ' + token)
      .expect(404);

    expect(avatars.read).not.toHaveBeenCalled();
  });

  it('rejects an avatar read if the session is revoked during lookup', async () => {
    prisma.user.findUnique
      .mockResolvedValueOnce({ authVersion: 4 })
      .mockResolvedValueOnce({ authVersion: 5 });

    await request(app.getHttpServer())
      .get(URL + '/' + OTHER)
      .set('Authorization', 'Bearer ' + token)
      .expect(401);
  });

  it('allows removal of only the authenticated user photo', async () => {
    await request(app.getHttpServer())
      .post(URL + '/remove')
      .set('Authorization', 'Bearer ' + token)
      .send({ userId: OTHER })
      .expect(200);

    expect(avatars.remove).toHaveBeenCalledWith(USER, 4);
  });

  it('rejects unauthenticated removal', async () => {
    await request(app.getHttpServer())
      .post(URL + '/remove')
      .expect(401);

    expect(avatars.remove).not.toHaveBeenCalled();
  });
});
