import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function repositoryFile(path: string): string {
  return readFileSync(resolve(process.cwd(), '..', path), 'utf8');
}

describe('GitHub deployment hardening', () => {
  it('keeps every deployment feature gate disabled by default', () => {
    const compose = repositoryFile('docker-compose.yml');
    const frontend = repositoryFile('frontend/Dockerfile');
    const example = repositoryFile('backend/.env.example');

    expect(compose).toContain(
      'GITHUB_INTEGRATION_ENABLED=${GITHUB_INTEGRATION_ENABLED:-false}',
    );
    expect(compose).toContain(
      'GITHUB_WEBHOOK_ENABLED=${GITHUB_WEBHOOK_ENABLED:-false}',
    );
    expect(compose).toContain(
      'VITE_GITHUB_INTEGRATION_ENABLED: ${VITE_GITHUB_INTEGRATION_ENABLED:-false}',
    );
    expect(frontend).toContain('ARG VITE_GITHUB_INTEGRATION_ENABLED=false');
    expect(example).toContain('GITHUB_INTEGRATION_ENABLED=false');
    expect(example).toContain('GITHUB_WEBHOOK_ENABLED=false');
  });

  it('does not log or refer OAuth callback query secrets', () => {
    const nginx = repositoryFile('frontend/nginx.conf');

    expect(nginx).toContain('$request_method $uri $server_protocol');
    expect(nginx).not.toContain('$request_uri');
    expect(nginx).toContain('Referrer-Policy no-referrer');
    expect(nginx).toContain('location = /github/callback');
    expect(nginx).toContain('Cache-Control "no-store"');
  });
});
