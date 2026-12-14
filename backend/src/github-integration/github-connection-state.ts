import { createHash, createHmac, randomBytes } from 'node:crypto';

export const GITHUB_CONNECTION_TTL_MS = 10 * 60 * 1000;

export function createGitHubConnectionState(): string {
  return randomBytes(32).toString('base64url');
}

export function hashGitHubConnectionState(state: string): string {
  return createHash('sha256').update(state, 'utf8').digest('hex');
}

export function deriveGitHubPkceVerifier(
  state: string,
  connectionSecret: string,
): string {
  return createHmac('sha256', connectionSecret)
    .update('taskforge-github-pkce-v1\0', 'utf8')
    .update(state, 'utf8')
    .digest('base64url');
}

export function createGitHubPkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}
