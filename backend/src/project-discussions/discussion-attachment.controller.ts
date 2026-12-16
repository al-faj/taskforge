import { BadRequestException, Controller, Get, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { DiscussionAttachmentKind } from '@prisma/client';
import express from 'express';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { isCurrentAuthVersion } from '../auth/auth-version.js';
import { ATTACHMENT_MAX_BYTES, validateAttachmentMetadata, validAttachmentIds } from './discussion-attachment-policy.js';
import type { AttachmentScope, AttachmentSession } from './discussion-attachment-stage.js';
import { DiscussionAttachmentHttpRuntime } from './discussion-attachment-http.runtime.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_ACTIVE = 2;
const MAX_BODY_TIME_MS = 30_000;

function uploadMetadata(header: unknown, organizationId: string, projectId: string, size: number) {
  const invalid = () => new BadRequestException('Invalid attachment');
  if (!ID.test(organizationId) || !ID.test(projectId) || typeof header !== 'string' ||
      header.length > 2048 || !/^[A-Za-z0-9_-]+$/u.test(header)) throw invalid();
  let value: unknown;
  try {
    const decoded = Buffer.from(header, 'base64url');
    if (decoded.toString('base64url') !== header) throw invalid();
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
  } catch { throw invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !['fileName', 'contentType', 'kind', 'taskId'].includes(key))) throw invalid();
  const kind = v.kind;
  if (kind !== DiscussionAttachmentKind.GENERAL && kind !== DiscussionAttachmentKind.TASK && kind !== DiscussionAttachmentKind.ANNOUNCEMENT) throw invalid();
  if (kind === DiscussionAttachmentKind.TASK ? typeof v.taskId !== 'string' || !ID.test(v.taskId) : v.taskId !== undefined) throw invalid();
  const metadata = validateAttachmentMetadata(v.fileName, v.contentType, size);
  if (!metadata) throw invalid();
  const scope: AttachmentScope = { organizationId, projectId, kind, ...(typeof v.taskId === 'string' ? { taskId: v.taskId } : {}) };
  return { metadata, scope };
}

function privateResponse(response: Response): void {
  response.set({ 'Cache-Control': 'private, no-store, no-transform', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
}

@Controller('discussion-attachments/:organizationId/:projectId')
export class DiscussionAttachmentController {
  private readonly uploads = new Set<string>();
  private readonly downloads = new Set<string>();
  private readonly parseBody = express.raw({ type: 'application/octet-stream', limit: ATTACHMENT_MAX_BYTES, inflate: false });

  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService, private readonly runtime: DiscussionAttachmentHttpRuntime) {}

  private async authenticate(request: Request): Promise<AttachmentSession> {
    const denied = () => new UnauthorizedException('Invalid or expired access token');
    const [type, token, ...extra] = (request.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token || extra.length) throw denied();
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown; av?: unknown; exp?: unknown }>(token, { algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || !ID.test(payload.sub) || typeof payload.exp !== 'number' ||
          !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) throw denied();
      const authVersion = payload.av === undefined ? 0 : payload.av;
      if (typeof authVersion !== 'number' || !await isCurrentAuthVersion(this.prisma, payload.sub, authVersion)) throw denied();
      return { userId: payload.sub, authVersion, expiresAt: payload.exp * 1000 };
    } catch { throw denied(); }
  }

  private readBody(request: Request, response: Response): Promise<number> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { request.destroy(); resolve(408); }, MAX_BODY_TIME_MS);
      this.parseBody(request, response, (error?: unknown) => {
        clearTimeout(timer);
        if (!error) { resolve(200); return; }
        const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
        resolve(status === 413 ? 413 : 400);
      });
    });
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async upload(@Param('organizationId') organizationId: string, @Param('projectId') projectId: string,
    @Req() request: Request, @Res() response: Response): Promise<void> {
    privateResponse(response);
    const services = this.runtime.requireEnabled();
    const session = await this.authenticate(request);
    if (request.headers['content-type'] !== 'application/octet-stream' ||
        (request.headers['content-encoding'] !== undefined && request.headers['content-encoding'] !== 'identity')) {
      response.status(415).end(); return;
    }
    const length = request.headers['content-length'];
    if (typeof length !== 'string' || !/^[0-9]{1,12}$/u.test(length) || request.headers['transfer-encoding'] !== undefined) {
      response.status(411).end(); return;
    }
    const size = Number(length);
    if (size > ATTACHMENT_MAX_BYTES) { response.status(413).end(); return; }
    const { metadata, scope } = uploadMetadata(request.headers['x-attachment-metadata'], organizationId, projectId, size);
    if (this.uploads.size >= MAX_ACTIVE || this.uploads.has(session.userId)) { response.status(429).end(); return; }
    this.uploads.add(session.userId);
    let lease: { release: () => Promise<void> } | null = null;
    try {
      try {
        lease = await services.admission.acquire('upload', session.userId);
      } catch {
        response.status(503).end();
        return;
      }
      if (!lease) {
        response.status(429).end();
        return;
      }
      if (request.aborted || response.destroyed) return;
      const status = await this.readBody(request, response);
      if (request.aborted || response.destroyed) return;
      if (status !== 200) { response.status(status).end(); return; }
      const body: unknown = request.body;
      if (typeof body === 'string' || Array.isArray(body) || !Buffer.isBuffer(body) || body.byteLength !== size) { response.status(400).end(); return; }
      const result = await services.stage.stage(session, scope, metadata.fileName, metadata.contentType, body);
      if (!response.destroyed) response.status(201).json(result);
    } finally {
      try {
        await lease?.release();
      } catch {
        // The unique reservation expires automatically.
      } finally {
        this.uploads.delete(session.userId);
      }
    }
  }

  @Get('metadata')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async metadata(@Param('organizationId') organizationId: string, @Param('projectId') projectId: string,
    @Req() request: Request, @Res() response: Response): Promise<void> {
    privateResponse(response);
    const services = this.runtime.requireEnabled();
    const session = await this.authenticate(request);
    const items = await services.metadata.list(session, organizationId, projectId, request.query.kind, request.query.parentIds);
    if (!response.destroyed) response.status(200).json({ items });
  }

  @Get(':id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async download(@Param('organizationId') organizationId: string, @Param('projectId') projectId: string,
    @Param('id') id: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    privateResponse(response);
    const services = this.runtime.requireEnabled();
    const session = await this.authenticate(request);
    if (!ID.test(organizationId) || !ID.test(projectId) || !validAttachmentIds([id])) { response.status(404).end(); return; }
    if (this.downloads.size >= MAX_ACTIVE || this.downloads.has(session.userId)) { response.status(429).end(); return; }
    this.downloads.add(session.userId);
    let lease: { release: () => Promise<void> } | null = null;
    try {
      try {
        lease = await services.admission.acquire('download', session.userId);
      } catch {
        response.status(503).end();
        return;
      }
      if (!lease) {
        response.status(429).end();
        return;
      }
      if (request.aborted || response.destroyed) return;
      const result = await services.reader.read(session, organizationId, projectId, id);
      if (response.destroyed) return;
      if (!validateAttachmentMetadata(result.fileName, result.contentType, result.sizeBytes) || result.bytes.length !== result.sizeBytes) { response.status(503).end(); return; }
      // Force downloads, even for PDFs. No original content is rendered in API origin.
      const encoded = encodeURIComponent(result.fileName).replace(/['()*]/gu, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
      response.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(result.sizeBytes),
        'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encoded}` });
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); response.off('finish', finish); response.off('close', finish); resolve(); };
        const timer = setTimeout(() => { response.destroy(); finish(); }, MAX_BODY_TIME_MS);
        response.once('finish', finish); response.once('close', finish);
        response.status(200).end(result.bytes);
      });
    } finally {
      try {
        await lease?.release();
      } catch {
        // The unique reservation expires automatically.
      } finally {
        this.downloads.delete(session.userId);
      }
    }
  }
}
