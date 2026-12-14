import { createPrivateKey, sign } from 'node:crypto';

const JWT_BACKDATE_SECONDS = 60;
const JWT_FUTURE_LIFETIME_SECONDS = 9 * 60;
const MINIMUM_RSA_MODULUS_BITS = 2048;

export interface CreateGitHubAppJwtInput {
  issuer: string;
  privateKey: string;
  now?: Date;
}

export class GitHubAppJwtError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubAppJwtError';
  }
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function createGitHubAppJwt(input: CreateGitHubAppJwtInput): string {
  if (
    input.issuer.length > 128 ||
    !/^(?:[1-9]\d{0,15}|[A-Za-z][A-Za-z0-9._-]+)$/.test(input.issuer)
  ) {
    throw new GitHubAppJwtError('GitHub App JWT issuer is invalid');
  }

  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new GitHubAppJwtError('JWT signing time is invalid');
  }

  let key;
  try {
    key = createPrivateKey(input.privateKey);
  } catch {
    throw new GitHubAppJwtError('GitHub App private key is invalid');
  }

  if (
    key.type !== 'private' ||
    key.asymmetricKeyType !== 'rsa' ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < MINIMUM_RSA_MODULUS_BITS
  ) {
    throw new GitHubAppJwtError(
      'GitHub App private key must be a 2048-bit or stronger RSA key',
    );
  }

  const nowSeconds = Math.floor(now.getTime() / 1000);
  const encodedHeader = encodeJson({ alg: 'RS256', typ: 'JWT' });
  const encodedPayload = encodeJson({
    iat: nowSeconds - JWT_BACKDATE_SECONDS,
    exp: nowSeconds + JWT_FUTURE_LIFETIME_SECONDS,
    iss: input.issuer,
  });
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  try {
    const signature = sign(
      'RSA-SHA256',
      Buffer.from(signingInput, 'ascii'),
      key,
    );
    return `${signingInput}.${signature.toString('base64url')}`;
  } catch {
    throw new GitHubAppJwtError('GitHub App JWT signing failed');
  }
}
