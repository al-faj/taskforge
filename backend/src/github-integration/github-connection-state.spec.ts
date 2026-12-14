import { describe, expect, it } from 'vitest';
import {
  createGitHubConnectionState,
  hashGitHubConnectionState,
  deriveGitHubPkceVerifier,
  createGitHubPkceChallenge,
  GITHUB_CONNECTION_TTL_MS,
} from './github-connection-state.js';

describe('GitHub connection state security', () => {
  const secret = 'synthetic-test-secret'.repeat(4);

  it('creates unique 256-bit URL-safe states', () => {
    const states = Array.from(
      { length: 100 },
      () => createGitHubConnectionState(),
    );

    expect(new Set(states).size).toBe(100);

    for (const state of states) {
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('produces a deterministic SHA-256 state hash', () => {
    const state = createGitHubConnectionState();

    expect(hashGitHubConnectionState(state))
      .toMatch(/^[0-9a-f]{64}$/);

    expect(hashGitHubConnectionState(state))
      .toBe(hashGitHubConnectionState(state));

    expect(hashGitHubConnectionState(state))
      .not.toBe(state);
  });

  it('distinguishes different states', () => {
    expect(hashGitHubConnectionState('first'))
      .not.toBe(hashGitHubConnectionState('second'));
  });

  it('derives deterministic URL-safe PKCE verifiers', () => {
    const state = createGitHubConnectionState();
    const verifier = deriveGitHubPkceVerifier(state, secret);

    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier)
      .toBe(deriveGitHubPkceVerifier(state, secret));
  });

  it('binds PKCE verifier to both secret and state', () => {
    const verifier = deriveGitHubPkceVerifier('first', secret);

    expect(verifier)
      .not.toBe(deriveGitHubPkceVerifier('second', secret));

    expect(verifier)
      .not.toBe(deriveGitHubPkceVerifier('first', secret + 'x'));
  });

  it('matches the RFC 7636 S256 test vector', () => {
    expect(createGitHubPkceChallenge(
      'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    )).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('keeps connection lifetime bounded to ten minutes', () => {
    expect(GITHUB_CONNECTION_TTL_MS).toBe(600_000);
  });
});
