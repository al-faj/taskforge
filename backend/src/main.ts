import { NestFactory } from '@nestjs/core';
import { SafeValidationPipe } from './common/graphql/safe-validation.js';
import { ConfigService } from '@nestjs/config';
import { securityHeaders } from './config/security-headers.js';
import { AppModule } from './app.module.js';
import express from 'express';
import { AI_N8N_VERIFY_PATH, AI_N8N_MAX_ENVELOPE_BYTES, isN8nDemoEnabled } from './ai-planning/ai-planning.constants.js';
import type { Request, Response, NextFunction } from 'express';
import { StructuredLogger } from './observability/structured-logger.service.js';
import type { INestApplication } from '@nestjs/common';
import { terminateAfterStartupFailure } from './common/startup-failure.js';

const logger = new StructuredLogger('api');
let application: INestApplication | undefined;

async function bootstrap() {
  logger.log({
    event: 'api.startup.started',
    message: 'Application startup started',
  });

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger,
  });
  application = app;
  app.enableShutdownHooks(['SIGINT', 'SIGTERM']);

  logger.log({
    event: 'api.startup.container_created',
    message: 'Application container created',
  });

  const config = app.get(ConfigService);
  const realDemo = isN8nDemoEnabled(config.get<string>('AI_PLANNER_PROVIDER'), config.get<string>('NODE_ENV'));
  if (realDemo) {
    app.use(AI_N8N_VERIFY_PATH, (request: Request, response: Response, next: NextFunction) => {
      if (request.method !== 'POST' || !request.is('application/json')) {
        response.sendStatus(415);
        return;
      }
      next();
    }, express.json({ limit: AI_N8N_MAX_ENVELOPE_BYTES, strict: true, inflate: false }));
  }
  // Limit other incoming request bodies to 1 MB.
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  const isProd = config.get<string>('NODE_ENV') === 'production';

  // Trusted proxy: only trust X-Forwarded-For from explicitly configured
  // reverse proxies. Defaults to false (secure) when TRUST_PROXY is absent.
  const trustProxy = config.get<string>('TRUST_PROXY');
  if (trustProxy) {
    const raw = trustProxy.trim();
    const expressApp = app.getHttpAdapter().getInstance();
    if (raw === 'loopback') {
      expressApp.set('trust proxy', raw);
    } else {
      expressApp.set('trust proxy', raw.split(',').map((p) => p.trim()));
    }
  }

  app.use(securityHeaders(isProd));

  // Sirf allowed origins browser se API call kar payenge.
  const origins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: origins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-organization-id', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
    credentials: false,
  });

  app.useGlobalPipes(new SafeValidationPipe({ whitelist: true }));

  const port = config.get<number>('PORT', 3000);
  const host = realDemo
    ? config.getOrThrow<string>('AI_N8N_LOCAL_BIND_HOST')
    : process.env.NODE_ENV === 'development' && process.env.HOST === '127.0.0.1'
      ? '127.0.0.1'
      : '0.0.0.0';

  logger.log({
    event: 'api.startup.listening',
    message: 'Initializing HTTP listener',
    host,
    port,
  });

  await app.listen(port, host);

  logger.log({
    event: 'api.startup.ready',
    message: 'HTTP listener is open',
    host,
    port,
  });
}

void bootstrap().catch((error: unknown) =>
  terminateAfterStartupFailure({ app: application, error, logger }),
);
