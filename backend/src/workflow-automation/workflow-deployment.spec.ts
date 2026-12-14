import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  validateApiEnv,
  validateWorkerEnv,
} from '../config/env.validation.js';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://qa:qa@127.0.0.1:1/isolated_qa',
  DATABASE_URL_UNPOOLED: 'postgresql://qa:qa@127.0.0.1:1/isolated_qa',
  JWT_ACCESS_SECRET: 'a'.repeat(48),
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '6379',
  REDIS_TLS: 'false',
  AI_PLANNER_PROVIDER: 'disabled',
  AI_ASSISTANT_ENABLED: 'false',
  GITHUB_INTEGRATION_ENABLED: 'false',
  GITHUB_WEBHOOK_ENABLED: 'false',
};

describe('Workflow deployment security', () => {
  it.each([validateApiEnv, validateWorkerEnv])(
    'accepts omitted and explicit boolean-string flags',
    validate => {
      expect(() => validate({ ...base })).not.toThrow();

      for (const value of ['true', 'false']) {
        expect(() => validate({
          ...base,
          WORKFLOW_AUTOMATION_ENABLED: value,
        })).not.toThrow();
      }
    },
  );

  it.each([
    'TRUE',
    'yes',
    '1',
    '',
    ' true ',
    true,
    null,
  ])('rejects malformed feature flag %s', value => {
    for (const validate of [validateApiEnv, validateWorkerEnv]) {
      expect(() => validate({
        ...base,
        WORKFLOW_AUTOMATION_ENABLED: value,
      })).toThrow(
        'WORKFLOW_AUTOMATION_ENABLED must be true or false',
      );
    }
  });

  it('keeps deployment flags disabled by default', () => {
    const read = (path: string) =>
      readFileSync(resolve(process.cwd(), '..', path), 'utf8');

    const compose = read('docker-compose.yml');

    expect(compose.match(
      /\$\{WORKFLOW_AUTOMATION_ENABLED:-false\}/g,
    )).toHaveLength(2);

    expect(compose).toContain(
      'VITE_WORKFLOW_AUTOMATION_ENABLED: ${VITE_WORKFLOW_AUTOMATION_ENABLED:-false}',
    );

    expect(read('frontend/Dockerfile')).toContain(
      'ARG VITE_WORKFLOW_AUTOMATION_ENABLED=false',
    );

    expect(read('backend/.env.example')).toContain(
      'WORKFLOW_AUTOMATION_ENABLED=false',
    );

    expect(read('frontend/.env.example')).toContain(
      'VITE_WORKFLOW_AUTOMATION_ENABLED=false',
    );
  });
});
