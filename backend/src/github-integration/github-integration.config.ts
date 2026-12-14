import { createPrivateKey } from 'node:crypto';

const MAX_PRIVATE_KEY_BASE64_LENGTH = 64 * 1024;
const MAX_SECRET_BYTES = 256;

function hasAsciiWhitespaceOrControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 32 || code === 127;
  });
}

function isBoundedSecret(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') >= 32 &&
    Buffer.byteLength(value, 'utf8') <= MAX_SECRET_BYTES &&
    !hasAsciiWhitespaceOrControl(value)
  );
}

export function decodeGitHubPrivateKey(value: string): string {
  if (
    value.length === 0 ||
    value.length > MAX_PRIVATE_KEY_BASE64_LENGTH ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  ) {
    throw new Error('GitHub App private key encoding is invalid');
  }

  const decoded = Buffer.from(value, 'base64');
  if (decoded.toString('base64') !== value) {
    throw new Error('GitHub App private key encoding is invalid');
  }

  const privateKey = decoded.toString('utf8');

  try {
    const key = createPrivateKey(privateKey);
    if (
      key.type !== 'private' ||
      key.asymmetricKeyType !== 'rsa' ||
      (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    ) {
      throw new Error('unsupported key');
    }
  } catch {
    throw new Error(
      'GitHub App private key must be a 2048-bit or stronger RSA key',
    );
  }

  return privateKey;
}

export function validateGitHubIntegrationEnvironment(
  config: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const enabled = config.GITHUB_INTEGRATION_ENABLED;

  if (enabled !== undefined && enabled !== 'true' && enabled !== 'false') {
    errors.push('GITHUB_INTEGRATION_ENABLED must be true or false');
    return errors;
  }

  // Omission and an explicit false both leave the integration inert. This also
  // permits secrets to be provisioned before the deployment gate is enabled.
  if (enabled !== 'true') {
    return errors;
  }

  if (
    typeof config.GITHUB_APP_ID !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(config.GITHUB_APP_ID)
  ) {
    errors.push('GITHUB_APP_ID must be a positive decimal GitHub App ID');
  }

  if (
    typeof config.GITHUB_APP_SLUG !== 'string' ||
    !/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(config.GITHUB_APP_SLUG)
  ) {
    errors.push('GITHUB_APP_SLUG must be a valid lowercase GitHub App slug');
  }

  if (
    typeof config.GITHUB_APP_CLIENT_ID !== 'string' ||
    config.GITHUB_APP_CLIENT_ID.length > 128 ||
    !/^[A-Za-z0-9._-]+$/.test(config.GITHUB_APP_CLIENT_ID)
  ) {
    errors.push('GITHUB_APP_CLIENT_ID must be a valid GitHub App client ID');
  }

  if (!isBoundedSecret(config.GITHUB_APP_CLIENT_SECRET)) {
    errors.push(
      'GITHUB_APP_CLIENT_SECRET must be 32-256 bytes without whitespace or control characters',
    );
  }

  if (!isBoundedSecret(config.GITHUB_WEBHOOK_SECRET)) {
    errors.push(
      'GITHUB_WEBHOOK_SECRET must be 32-256 bytes without whitespace or control characters',
    );
  }

  if (!isBoundedSecret(config.GITHUB_CONNECTION_SECRET)) {
    errors.push(
      'GITHUB_CONNECTION_SECRET must be 32-256 bytes without whitespace or control characters',
    );
  }

  if (
    typeof config.GITHUB_APP_CLIENT_SECRET === 'string' &&
    config.GITHUB_APP_CLIENT_SECRET === config.GITHUB_WEBHOOK_SECRET
  ) {
    errors.push('GitHub App client and webhook secrets must be different');
  }

  const githubSecrets = [
    config.GITHUB_APP_CLIENT_SECRET,
    config.GITHUB_WEBHOOK_SECRET,
    config.GITHUB_CONNECTION_SECRET,
  ].filter((value): value is string => typeof value === 'string');
  if (new Set(githubSecrets).size !== githubSecrets.length) {
    errors.push('GitHub integration secrets must all be different');
  }

  const callbackUrl = config.GITHUB_OAUTH_CALLBACK_URL;
  if (typeof callbackUrl !== 'string') {
    errors.push('GITHUB_OAUTH_CALLBACK_URL is required when GitHub is enabled');
  } else {
    try {
      const url = new URL(callbackUrl);
      const localHttp =
        url.protocol === 'http:' &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
      if (
        (url.protocol !== 'https:' &&
          !(config.NODE_ENV !== 'production' && localHttp)) ||
        url.username !== '' ||
        url.password !== '' ||
        url.search !== '' ||
        url.hash !== '' ||
        url.pathname === '/'
      ) {
        throw new Error('invalid callback');
      }
    } catch {
      errors.push(
        'GITHUB_OAUTH_CALLBACK_URL must be an exact HTTPS callback URL without query, fragment, or credentials',
      );
    }
  }

  if (typeof config.GITHUB_APP_PRIVATE_KEY_BASE64 !== 'string') {
    errors.push(
      'GITHUB_APP_PRIVATE_KEY_BASE64 is required when GitHub is enabled',
    );
  } else {
    try {
      decodeGitHubPrivateKey(config.GITHUB_APP_PRIVATE_KEY_BASE64);
    } catch (error) {
      errors.push(
        error instanceof Error
          ? error.message
          : 'GitHub App private key is invalid',
      );
    }
  }

  return errors;
}
