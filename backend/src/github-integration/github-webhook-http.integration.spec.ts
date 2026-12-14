import {
  Body,
  Controller,
  Module,
  Post,
  type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import { gzipSync } from 'node:zlib';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  GitHubWebhookIngressService,
} from './github-webhook-ingress.service.js';
import {
  GitHubWebhookController,
} from './github-webhook.controller.js';
import {
  configureGitHubWebhookBodyParser,
  GITHUB_WEBHOOK_PATH,
} from './github-webhook-http.js';
import {
  MAX_WEBHOOK_BYTES,
} from './github-webhook-keyring.js';

describe('GitHub webhook HTTP security', () => {
  let app: INestApplication;
  let origin: string;

  const ingress = {
    accept: vi.fn<GitHubWebhookIngressService['accept']>(),
  };

  const raw = '{ "repository": {"id":123},\n  "value": "private" }';

  const headers = {
    'content-type': 'application/json',
    'x-hub-signature-256': 'sha256=' + 'a'.repeat(64),
    'x-github-delivery': '11111111-1111-4111-8111-111111111111',
    'x-github-event': 'push',
  };

  @Controller('qa-json')
  class JsonController {
    @Post()
    receive(@Body() body: unknown): unknown {
      return body;
    }
  }

  @Module({
    controllers: [
      GitHubWebhookController,
      JsonController,
    ],
    providers: [{
      provide: GitHubWebhookIngressService,
      useValue: ingress,
    }],
  })
  class TestModule {}

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, {
      bodyParser: false,
      logger: false,
    });

    configureGitHubWebhookBodyParser(app);

    app.use(express.json({ limit: '1mb' }));

    await app.listen(0, '127.0.0.1');

    origin = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    ingress.accept.mockReset();
    ingress.accept.mockResolvedValue('accepted');
  });

  function send(
    body: string = raw,
    requestHeaders: Record<string, string> = headers,
  ) {
    return fetch(origin + GITHUB_WEBHOOK_PATH, {
      method: 'POST',
      headers: requestHeaders,
      body,
    });
  }

  it('preserves exact original signed bytes', async () => {
    const response = await send();

    expect(response.status).toBe(202);

    expect(await response.json()).toEqual({
      accepted: true,
    });

    expect(ingress.accept).toHaveBeenCalledWith(
      Buffer.from(raw),
      {
        signature: headers['x-hub-signature-256'],
        deliveryId: headers['x-github-delivery'],
        eventName: headers['x-github-event'],
      },
    );
  });

  it('passes malformed JSON as raw bytes for authenticated validation', async () => {
    ingress.accept.mockResolvedValue('invalid');

    const response = await send('{invalid-json');

    expect(response.status).toBe(400);

    expect(ingress.accept).toHaveBeenCalledWith(
      Buffer.from('{invalid-json'),
      expect.any(Object),
    );
  });

  it('preserves normal JSON parsing for other routes', async () => {
    const response = await fetch(origin + '/qa-json', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Synthetic QA',
      }),
    });

    expect(response.status).toBe(201);

    expect(await response.json()).toEqual({
      name: 'Synthetic QA',
    });

    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects a missing signature', async () => {
    const response = await send(raw, {
      ...headers,
      'x-hub-signature-256': '',
    });

    expect(response.status).toBe(401);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects multiple signature values', async () => {
    const response = await send(raw, {
      ...headers,
      'x-hub-signature-256':
        `${headers['x-hub-signature-256']}, sha256=invalid`,
    });

    expect(response.status).toBe(401);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects missing event headers', async () => {
    const response = await send(raw, {
      ...headers,
      'x-github-event': '',
    });

    expect(response.status).toBe(400);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects unsupported content types', async () => {
    const response = await send(raw, {
      ...headers,
      'content-type': 'text/plain',
    });

    expect(response.status).toBe(415);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects compressed webhook bodies', async () => {
    const response = await fetch(
      origin + GITHUB_WEBHOOK_PATH,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-encoding': 'gzip',
        },
        body: new Uint8Array(gzipSync(raw)),
      },
    );

    expect(response.status).toBe(415);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it('rejects oversized payloads before ingress processing', async () => {
    const response = await send(
      'x'.repeat(MAX_WEBHOOK_BYTES + 1),
    );

    expect(response.status).toBe(413);
    expect(ingress.accept).not.toHaveBeenCalled();
  });

  it.each([
    ['ignored', 202],
    ['invalid', 400],
    ['unauthorized', 401],
    ['conflict', 409],
    ['disabled', 404],
  ] as const)('maps %s to HTTP %s', async (result, status) => {
    ingress.accept.mockResolvedValue(result);

    const response = await send();

    expect(response.status).toBe(status);

    if (result === 'ignored') {
      expect(await response.json()).toEqual({
        accepted: true,
      });
    }
  });

  it('returns sanitized HTTP errors when persistence fails', async () => {
    ingress.accept.mockRejectedValue(
      new Error('synthetic-private-database-secret'),
    );

    const response = await send();

    expect(response.status).toBe(503);

    expect(await response.text())
      .not.toContain('synthetic-private-database-secret');
  });
});
