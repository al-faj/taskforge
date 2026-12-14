import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { AiPlanningVerifierAppModule } from './ai-planning/ai-planning-verifier-app.module.js';
import {
  AI_N8N_MAX_ENVELOPE_BYTES,
  AI_N8N_VERIFY_PATH,
  isN8nEnabled,
} from './ai-planning/ai-planning.constants.js';
import { terminateAfterStartupFailure } from './common/startup-failure.js';
import { StructuredLogger } from './observability/structured-logger.service.js';

const logger = new StructuredLogger('ai-verifier');
let application: INestApplication | undefined;

async function bootstrap() {
  const app = await NestFactory.create(AiPlanningVerifierAppModule, {
    bodyParser: false,
    logger,
  });
  application = app;
  app.enableShutdownHooks(['SIGINT', 'SIGTERM']);

  const config = app.get(ConfigService);
  if (
    !isN8nEnabled(
      config.get<string>('AI_PLANNER_PROVIDER'),
      config.get<string>('NODE_ENV'),
      config.get<string>('AI_N8N_PRODUCTION_ENABLED'),
    )
  ) {
    throw new Error('AI planning verifier is disabled');
  }

  app.use(
    AI_N8N_VERIFY_PATH,
    (request: Request, response: Response, next: NextFunction) => {
      if (request.method !== 'POST' || !request.is('application/json')) {
        response.sendStatus(415);
        return;
      }
      next();
    },
    express.json({
      limit: AI_N8N_MAX_ENVELOPE_BYTES,
      strict: true,
      inflate: false,
    }),
  );

  const host = config.getOrThrow<string>('AI_N8N_VERIFIER_BIND_HOST');
  const port = config.get<number>('AI_N8N_VERIFIER_PORT', 3001);
  await app.listen(port, host);

  logger.log({
    event: 'ai_verifier.startup.ready',
    message: 'Private AI planning verifier is ready',
    host,
    port,
  });
}

void bootstrap().catch((error: unknown) =>
  terminateAfterStartupFailure({
    app: application,
    error,
    logger,
    processName: 'ai-verifier',
  }),
);
