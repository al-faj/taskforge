import type { INestApplication } from '@nestjs/common';
import express from 'express';
import { MAX_WEBHOOK_BYTES } from './github-webhook-keyring.js';

export const GITHUB_WEBHOOK_PATH = '/github/webhook';

/**
 * Register before the application's normal JSON body parser.
 * Never reconstruct signed payloads with JSON.stringify().
 */
export function configureGitHubWebhookBodyParser(
  app: INestApplication,
): void {
  app.use(
    GITHUB_WEBHOOK_PATH,
    express.raw({
      type: () => true,
      limit: MAX_WEBHOOK_BYTES,
      inflate: false,
    }),
  );
}
