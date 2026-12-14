import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createGitHubAppJwt, GitHubAppJwtError } from './github-app-jwt.js';

describe('createGitHubAppJwt', () => {
  let privateKeyPem: string;
  let publicKey: KeyObject;

  beforeAll(() => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKeyPem = pair.privateKey.export({
      format: 'pem',
      type: 'pkcs8',
    }) as string;
    publicKey = pair.publicKey;
  });

  it('creates a short-lived RS256 token with clock-skew backdating', () => {
    const now = new Date('2026-12-08T12:34:56.789Z');
    const token = createGitHubAppJwt({
      issuer: 'Iv1.taskforgeclient',
      privateKey: privateKeyPem,
      now,
    });
    const [encodedHeader, encodedPayload, encodedSignature] = token.split('.');

    expect(
      JSON.parse(Buffer.from(encodedHeader!, 'base64url').toString('utf8')),
    ).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    expect(
      JSON.parse(Buffer.from(encodedPayload!, 'base64url').toString('utf8')),
    ).toEqual({
      iat: Math.floor(now.getTime() / 1000) - 60,
      exp: Math.floor(now.getTime() / 1000) + 540,
      iss: 'Iv1.taskforgeclient',
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii'),
        publicKey,
        Buffer.from(encodedSignature!, 'base64url'),
      ),
    ).toBe(true);
  });

  it('accepts a numeric application ID as the issuer', () => {
    expect(
      createGitHubAppJwt({
        issuer: '123456',
        privateKey: privateKeyPem,
        now: new Date('2026-12-08T00:00:00Z'),
      }).split('.'),
    ).toHaveLength(3);
  });

  it.each(['', ' invalid', 'https://github.com/app', 'a'.repeat(129)])(
    'rejects an invalid issuer without echoing it: %s',
    (issuer) => {
      expect(() =>
        createGitHubAppJwt({ issuer, privateKey: privateKeyPem }),
      ).toThrow(new GitHubAppJwtError('GitHub App JWT issuer is invalid'));
    },
  );

  it('rejects malformed and non-RSA private keys', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

    for (const privateKey of [
      'not-a-private-key',
      ec.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    ]) {
      expect(() =>
        createGitHubAppJwt({ issuer: 'Iv1.taskforgeclient', privateKey }),
      ).toThrow(GitHubAppJwtError);
    }
  });

  it('rejects an intentionally undersized RSA test key before signing', () => {
    // Deliberate negative security fixture: never used to sign a token.
    const weak = generateKeyPairSync('rsa', { modulusLength: 1024 });
    expect(weak.privateKey.asymmetricKeyDetails?.modulusLength).toBe(1024);
    expect(() => createGitHubAppJwt({
      issuer: 'Iv1.taskforgeclient',
      privateKey: weak.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    })).toThrow('GitHub App private key must be a 2048-bit or stronger RSA key');
  });

  it('rejects an invalid signing time', () => {
    expect(() =>
      createGitHubAppJwt({
        issuer: 'Iv1.taskforgeclient',
        privateKey: privateKeyPem,
        now: new Date(Number.NaN),
      }),
    ).toThrow(/signing time is invalid/);
  });
});
