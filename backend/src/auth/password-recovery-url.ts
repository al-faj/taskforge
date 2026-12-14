import type { ConfigService } from '@nestjs/config';

export function recoveryFrontendUrl(
  config: ConfigService,
): URL {
  const configured = config.get<string>('FRONTEND_URL');

  if (!configured) {
    throw new Error('Password recovery frontend URL is not configured');
  }

  const url = new URL(configured);

  const local = [
    'localhost',
    '127.0.0.1',
    '[::1]',
  ].includes(url.hostname);

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (
      url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        local &&
        config.get('NODE_ENV') !== 'production'
      )
    )
  ) {
    throw new Error('Invalid password recovery frontend URL');
  }

  return url;
}
