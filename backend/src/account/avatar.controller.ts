import {
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import express from 'express';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { isCurrentAuthVersion } from '../auth/auth-version.js';
import { AvatarService } from './avatar.service.js';
import { AVATAR_UPLOAD_MAX_BYTES } from './avatar-image.js';

const MAX_ACTIVE_UPLOADS = 2;
const MAX_BODY_TIME_MS = 30_000;

const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AvatarSession = {
  userId: string;
  authVersion: number;
  expiresAt: number;
};

@Controller('account/avatar')
export class AvatarController {
  private readonly activeUploads = new Set<string>();

  private readonly parseImage = express.raw({
    type: () => true,
    limit: AVATAR_UPLOAD_MAX_BYTES,
    inflate: false,
  });

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly avatars: AvatarService,
  ) {}

  private async authenticate(
    request: Request,
  ): Promise<AvatarSession> {
    const [type, token, ...extra] =
      (request.headers.authorization ?? '').split(' ');

    if (type !== 'Bearer' || !token || extra.length > 0) {
      throw new UnauthorizedException(
        'Invalid or expired access token',
      );
    }

    try {
      const payload = await this.jwt.verifyAsync<{
        sub?: unknown;
        av?: unknown;
        exp?: unknown;
      }>(token, {
        algorithms: ['HS256'],
      });

      if (
        typeof payload?.sub !== 'string' ||
        !payload.sub.trim() ||
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.exp) ||
        payload.exp * 1000 <= Date.now()
      ) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      const authVersion =
        payload.av === undefined ? 0 : payload.av;

      if (
        typeof authVersion !== 'number' ||
        !await isCurrentAuthVersion(
          this.prisma,
          payload.sub,
          authVersion,
        )
      ) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      return {
        userId: payload.sub,
        authVersion,
        expiresAt: payload.exp * 1000,
      };
    } catch {
      throw new UnauthorizedException(
        'Invalid or expired access token',
      );
    }
  }

  private preventCaching(response: Response): void {
    response.set({
      'Cache-Control': 'private, no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  private readImageBody(
    request: Request,
    response: Response,
  ): Promise<number> {
    return new Promise(resolve => {
      // An absolute deadline, not an idle timeout: trickling bytes cannot
      // retain an upload slot indefinitely.
      const timer = setTimeout(() => {
        request.destroy();
        resolve(408);
      }, MAX_BODY_TIME_MS);
      this.parseImage(request, response, (error?: unknown) => {
        clearTimeout(timer);
        if (!error) {
          resolve(200);
          return;
        }

        const status =
          typeof error === 'object' &&
          error !== null &&
          'status' in error
            ? error.status
            : undefined;

        resolve(status === 413 ? 413 : 400);
      });
    });
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async upload(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    this.preventCaching(response);

    const session = await this.authenticate(request);
    const contentType = request.headers['content-type'];

    if (
      typeof contentType !== 'string' ||
      !ALLOWED_TYPES.has(contentType)
    ) {
      response.status(415).end();
      return;
    }

    const encoding = request.headers['content-encoding'];

    if (encoding !== undefined && encoding !== 'identity') {
      response.status(415).end();
      return;
    }

    const length = request.headers['content-length'];
    if (
      typeof length !== 'string' ||
      !/^[0-9]{1,12}$/u.test(length) ||
      request.headers['transfer-encoding'] !== undefined
    ) {
      response.status(411).end();
      return;
    }
    const size = Number(length);
    if (size > AVATAR_UPLOAD_MAX_BYTES) {
      response.status(413).end();
      return;
    }
    if (size === 0) {
      response.status(400).end();
      return;
    }
    if (request.aborted || response.destroyed) return;

    if (
      this.activeUploads.size >= MAX_ACTIVE_UPLOADS ||
      this.activeUploads.has(session.userId)
    ) {
      response.set('Retry-After', '2');
      response.status(429).end();
      return;
    }

    this.activeUploads.add(session.userId);

    try {
      const status = await this.readImageBody(request, response);

      if (request.aborted || response.destroyed) return;

      if (status !== 200) {
        response.status(status).end();
        return;
      }

      const body: unknown = request.body;

      if (typeof body === 'string' || Array.isArray(body) || !Buffer.isBuffer(body) || body.byteLength !== size) {
        response.status(400).end();
        return;
      }

      if (body.byteLength > AVATAR_UPLOAD_MAX_BYTES) {
        response.status(413).end();
        return;
      }

      if (session.expiresAt <= Date.now()) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      const result = await this.avatars.upload(
        session.userId,
        session.authVersion,
        body,
        contentType,
      );

      response.status(200).json(result);
    } finally {
      this.activeUploads.delete(session.userId);
    }
  }

  @Post('remove')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async remove(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    this.preventCaching(response);

    const session = await this.authenticate(request);

    if (this.activeUploads.has(session.userId)) {
      response.set('Retry-After', '2');
      response.status(429).end();
      return;
    }

    this.activeUploads.add(session.userId);

    try {
      const result = await this.avatars.remove(
        session.userId,
        session.authVersion,
      );

      response.status(200).json(result);
    } finally {
      this.activeUploads.delete(session.userId);
    }
  }

  @Get(':userId')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async read(
    @Param('userId') targetId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    this.preventCaching(response);

    const session = await this.authenticate(request);

    if (!USER_ID_PATTERN.test(targetId)) {
      response.status(404).end();
      return;
    }

    const bytes = await this.avatars.read(
      session.userId,
      targetId,
    );

    if (
      session.expiresAt <= Date.now() ||
      !await isCurrentAuthVersion(
        this.prisma,
        session.userId,
        session.authVersion,
      )
    ) {
      throw new UnauthorizedException(
        'Invalid or expired access token',
      );
    }

    // Missing photos and inaccessible photos use the same response.
    if (!bytes) {
      response.status(404).end();
      return;
    }

    response.set({
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.length),
      'Content-Disposition': 'inline; filename="avatar.webp"',
    });

    response.status(200).end(bytes);
  }
}
