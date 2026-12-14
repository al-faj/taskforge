import { validateAssistantEnvironment } from '../ai-assistant/ai-assistant-config.js';
import { isValidTrustedProxyAddress } from './trusted-proxy.js';
import { validateGitHubWebhookEnvironment } from '../github-integration/github-webhook-keyring.js';
import { validateGitHubIntegrationEnvironment } from '../github-integration/github-integration.config.js';

const REQUIRED = [
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'JWT_ACCESS_SECRET',
] as const;

const NODE_ENVS = ['development', 'production', 'test'];

function containsAsciiControl(value: string, includeSpace = false): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < (includeSpace ? 33 : 32) || code === 127;
  });
}

function isPrivateBindHost(host: string): boolean {
  if (host === '0.0.0.0' || host === '127.0.0.1') return true;
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  const octets = host.split('.').map(Number);
  if (octets.some((n, i) => n > 255 || String(n) !== host.split('.')[i]))
    return false;
  const [a, b] = octets;
  return (
    a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
  );
}

type RuntimeRole = 'all' | 'api' | 'worker';

export function validateEnv(
  config: Record<string, unknown>,
  runtimeRole: RuntimeRole = 'all',
) {
  const errors: string[] = [];

  // Required environment variables
  for (const key of REQUIRED) {
    const value = config[key];

    if (typeof value !== 'string' || value.trim() === '') {
      errors.push(`${key} is required`);
    }
  }

  // JWT access-token secret
  const secret = config.JWT_ACCESS_SECRET;

  if (typeof secret === 'string' && secret.length < 32) {
    errors.push('JWT_ACCESS_SECRET must be at least 32 characters');
  }

  // Metrics endpoint bearer token. Production must explicitly configure a
  // separate high-entropy token; outside production the endpoint remains
  // inaccessible when this value is omitted.
  const metricsToken = config.METRICS_ACCESS_TOKEN;

  if (
    config.NODE_ENV === 'production' &&
    (typeof metricsToken !== 'string' || metricsToken.length < 32)
  ) {
    errors.push(
      'METRICS_ACCESS_TOKEN is required in production and must be at least 32 characters',
    );
  } else if (
    metricsToken !== undefined &&
    (typeof metricsToken !== 'string' ||
      metricsToken.length < 32 ||
      Array.from(metricsToken).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 32 || code === 127;
      }))
  ) {
    errors.push(
      'METRICS_ACCESS_TOKEN must be at least 32 non-whitespace characters',
    );
  }

  // Application port
  const port = config.PORT;

  if (
    port !== undefined &&
    ((typeof port !== 'string' && typeof port !== 'number') ||
      String(port).trim() === '' ||
      !Number.isInteger(Number(port)) ||
      Number(port) < 1 ||
      Number(port) > 65535)
  ) {
    errors.push('PORT must be an integer between 1 and 65535');
  }

  // CORS origins
  const corsOrigins = config.CORS_ORIGINS;

  if (
    config.NODE_ENV === 'production' &&
    (typeof corsOrigins !== 'string' || corsOrigins.trim() === '')
  ) {
    errors.push('CORS_ORIGINS is required in production');
  }

  if (corsOrigins !== undefined) {
    if (typeof corsOrigins !== 'string') {
      errors.push(
        'CORS_ORIGINS must be a comma-separated list of HTTP/HTTPS origins',
      );
    } else {
      const origins = corsOrigins.split(',').map((origin) => origin.trim());

      if (
        origins.some(
          (origin) =>
            origin === '' ||
            origin === '*' ||
            (() => {
              try {
                const url = new URL(origin);

                return (
                  !['http:', 'https:'].includes(url.protocol) ||
                  url.origin !== origin ||
                  url.username !== '' ||
                  url.password !== ''
                );
              } catch {
                return true;
              }
            })(),
        )
      ) {
        errors.push(
          'CORS_ORIGINS must contain only valid HTTP/HTTPS origins without paths or wildcards',
        );
      }
    }
  }

  // Frontend base URL for invitation links
  const frontendUrl = config.FRONTEND_URL;

  if (frontendUrl !== undefined) {
    if (typeof frontendUrl !== 'string' || frontendUrl.trim() === '') {
      errors.push('FRONTEND_URL must be a valid HTTP/HTTPS base URL');
    } else {
      try {
        const url = new URL(frontendUrl);

        if (
          !['http:', 'https:'].includes(url.protocol) ||
          url.origin !== frontendUrl ||
          url.username !== '' ||
          url.password !== '' ||
          (config.NODE_ENV === 'production' && url.protocol !== 'https:')
        ) {
          errors.push(
            'FRONTEND_URL must be a valid base URL without paths; production requires HTTPS',
          );
        }
      } catch {
        errors.push('FRONTEND_URL must be a valid HTTP/HTTPS base URL');
      }
    }
  }

  // Transactional email provider. SMTP remains the default so existing
  // deployments and local Mailpit continue to work without EMAIL_PROVIDER.
  const emailProvider = config.EMAIL_PROVIDER;

  if (
    emailProvider !== undefined &&
    (typeof emailProvider !== 'string' ||
      !['smtp', 'brevo'].includes(emailProvider))
  ) {
    errors.push('EMAIL_PROVIDER must be either smtp or brevo');
  }

  if (emailProvider === 'brevo') {
    const apiKey = config.BREVO_API_KEY;
    const senderEmail = config.BREVO_SENDER_EMAIL;
    const senderName = config.BREVO_SENDER_NAME;

    if (
      typeof apiKey !== 'string' ||
      apiKey.trim() === '' ||
      containsAsciiControl(apiKey, true)
    ) {
      errors.push('BREVO_API_KEY is required for the Brevo email provider');
    }

    if (
      typeof senderEmail !== 'string' ||
      senderEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)
    ) {
      errors.push(
        'BREVO_SENDER_EMAIL must be a valid email address for the Brevo email provider',
      );
    }

    if (
      senderName !== undefined &&
      (typeof senderName !== 'string' ||
        senderName.trim() === '' ||
        senderName.length > 100 ||
        containsAsciiControl(senderName))
    ) {
      errors.push(
        'BREVO_SENDER_NAME must be 1-100 characters without control characters',
      );
    }
  }

  // AI Project Planner. Omission is intentionally equivalent to disabled so
  // existing deployments don't acquire new startup requirements.
  const aiPlannerProvider = config.AI_PLANNER_PROVIDER;
  if (
    aiPlannerProvider !== undefined &&
    (typeof aiPlannerProvider !== 'string' ||
      !['disabled', 'mock', 'n8n'].includes(aiPlannerProvider))
  ) {
    errors.push('AI_PLANNER_PROVIDER must be disabled, mock, or n8n');
  }

  if (config.NODE_ENV === 'production' && aiPlannerProvider === 'mock') {
    errors.push('AI_PLANNER_PROVIDER=mock is forbidden in production');
  }

  const productionEnabled = config.AI_N8N_PRODUCTION_ENABLED;
  if (
    productionEnabled !== undefined &&
    productionEnabled !== 'true' &&
    productionEnabled !== 'false'
  ) {
    errors.push('AI_N8N_PRODUCTION_ENABLED must be true or false');
  }
  if (productionEnabled === 'true' && config.NODE_ENV !== 'production') {
    errors.push('AI_N8N_PRODUCTION_ENABLED may be true only in production');
  }

  const generalPlanning = config.AI_N8N_GENERAL_PLANNING;

  if (
    generalPlanning !== undefined &&
    generalPlanning !== 'true' &&
    generalPlanning !== 'false'
  ) {
    errors.push('AI_N8N_GENERAL_PLANNING must be true or false');
  }

  if (
    generalPlanning === 'true' &&
    (aiPlannerProvider !== 'n8n' ||
      (config.NODE_ENV === 'production' && productionEnabled !== 'true'))
  ) {
    errors.push('General AI planning requires an enabled n8n provider');
  }

  if (aiPlannerProvider === 'n8n') {
    const validateOutbound = runtimeRole === 'all' || runtimeRole === 'worker';
    const validateVerifier = runtimeRole === 'all';
    const webhookUrl = config.AI_N8N_WEBHOOK_URL;
    const hmacSecret = config.AI_N8N_HMAC_SECRET;
    const internalVerifySecret = config.AI_N8N_INTERNAL_VERIFY_SECRET;
    const webhookAuth = config.AI_N8N_WEBHOOK_AUTH_SECRET;
    const originAllowlist = config.AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST;
    const ipAllowlist = config.AI_N8N_WEBHOOK_IP_ALLOWLIST;
    const bindHost = config.AI_N8N_VERIFIER_BIND_HOST;
    const verifierPort = config.AI_N8N_VERIFIER_PORT;

    if (config.NODE_ENV === 'production' && productionEnabled !== 'true') {
      errors.push('Production n8n requires AI_N8N_PRODUCTION_ENABLED=true');
    }

    if (
      validateOutbound &&
      (typeof webhookUrl !== 'string' || webhookUrl.trim() === '')
    ) {
      errors.push(
        'AI_N8N_WEBHOOK_URL is required for the n8n AI planner provider',
      );
    } else if (validateOutbound && typeof webhookUrl === 'string') {
      try {
        const url = new URL(webhookUrl);
        if (config.NODE_ENV === 'production') {
          if (
            typeof originAllowlist !== 'string' ||
            typeof ipAllowlist !== 'string'
          )
            throw new Error('missing production allowlist');
          validateProductionN8nUrl(webhookUrl, originAllowlist);
          parseIpAllowlist(ipAllowlist);
        } else if (
          url.protocol !== 'http:' ||
          url.hostname !== '127.0.0.1' ||
          url.port !== '5679' ||
          url.pathname !== '/webhook/taskforge-ai' ||
          url.search ||
          url.username ||
          url.password ||
          url.hash
        )
          throw new Error('invalid local n8n URL');
      } catch {
        errors.push(
          config.NODE_ENV === 'production'
            ? 'AI_N8N_WEBHOOK_URL must be an allowlisted HTTPS endpoint and every resolved address must be covered by AI_N8N_WEBHOOK_IP_ALLOWLIST'
            : 'AI_N8N_WEBHOOK_URL must be the loopback HTTP test endpoint with the exact /webhook/taskforge-ai path',
        );
      }
    }

    if (config.NODE_ENV === 'production' && validateOutbound) {
      try {
        if (typeof originAllowlist !== 'string') throw new Error('missing');
        parseN8nOrigins(originAllowlist);
      } catch {
        errors.push(
          'AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST must contain exact HTTPS origins with DNS hostnames',
        );
      }
      try {
        if (typeof ipAllowlist !== 'string') throw new Error('missing');
        parseIpAllowlist(ipAllowlist);
      } catch {
        errors.push(
          'AI_N8N_WEBHOOK_IP_ALLOWLIST must contain canonical IPv4 or IPv6 CIDR ranges',
        );
      }
    }

    if (
      validateOutbound &&
      (typeof hmacSecret !== 'string' ||
        hmacSecret.length < 32 ||
        containsAsciiControl(hmacSecret, true))
    ) {
      errors.push(
        'AI_N8N_HMAC_SECRET must be at least 32 non-whitespace characters for the n8n AI planner provider',
      );
    }
    if (
      validateVerifier &&
      (typeof internalVerifySecret !== 'string' ||
        internalVerifySecret.length < 32 ||
        containsAsciiControl(internalVerifySecret, true))
    ) {
      errors.push(
        'AI_N8N_INTERNAL_VERIFY_SECRET must be at least 32 non-whitespace characters for the n8n verifier',
      );
    }
    if (
      validateOutbound &&
      (typeof webhookAuth !== 'string' ||
        webhookAuth.length < 32 ||
        containsAsciiControl(webhookAuth, true))
    ) {
      errors.push(
        'AI_N8N_WEBHOOK_AUTH_SECRET must be at least 32 non-whitespace characters',
      );
    }
    if (
      validateVerifier &&
      (typeof bindHost !== 'string' ||
        !isPrivateBindHost(bindHost) ||
        (config.NODE_ENV === 'production' && bindHost === '0.0.0.0'))
    ) {
      errors.push(
        'AI_N8N_VERIFIER_BIND_HOST must be a private IPv4 bind address',
      );
    }
    if (
      validateVerifier &&
      ((typeof verifierPort !== 'string' && typeof verifierPort !== 'number') ||
        !Number.isInteger(Number(verifierPort)) ||
        Number(verifierPort) < 1 ||
        Number(verifierPort) > 65535)
    ) {
      errors.push(
        'AI_N8N_VERIFIER_PORT must be an integer between 1 and 65535',
      );
    }
    if (
      typeof webhookAuth === 'string' &&
      (webhookAuth === hmacSecret || webhookAuth === internalVerifySecret)
    ) {
      errors.push(
        'AI planner webhook authentication secrets must be different',
      );
    }
    if (
      typeof hmacSecret === 'string' &&
      typeof internalVerifySecret === 'string' &&
      hmacSecret === internalVerifySecret
    ) {
      errors.push(
        'AI_N8N_HMAC_SECRET and AI_N8N_INTERNAL_VERIFY_SECRET must be different',
      );
    }
  }

  // Redis port
  const redisPort = config.REDIS_PORT;

  if (
    redisPort !== undefined &&
    ((typeof redisPort !== 'string' && typeof redisPort !== 'number') ||
      String(redisPort).trim() === '' ||
      !Number.isInteger(Number(redisPort)) ||
      Number(redisPort) < 1 ||
      Number(redisPort) > 65535)
  ) {
    errors.push('REDIS_PORT must be an integer between 1 and 65535');
  }

  // Redis connection settings
  for (const key of [
    'REDIS_HOST',
    'REDIS_USERNAME',
    'REDIS_PASSWORD',
  ] as const) {
    const value = config[key];

    if (
      value !== undefined &&
      (typeof value !== 'string' || value.trim() === '')
    ) {
      errors.push(`${key} must be a non-empty string when provided`);
    }
  }

  // Redis TLS
  if (
    config.REDIS_TLS !== undefined &&
    config.REDIS_TLS !== 'true' &&
    config.REDIS_TLS !== 'false'
  ) {
    errors.push('REDIS_TLS must be either true or false');
  }

  for (const [key, minimum, maximum] of [
    ['DATABASE_CONNECTION_LIMIT', 1, 10],
    ['DATABASE_POOL_TIMEOUT_SECONDS', 1, 60],
    ['WORKER_CONCURRENCY', 1, 4],
    ['WORKER_DRAIN_DELAY_SECONDS', 1, 180],
    ['OUTBOX_POLL_INTERVAL_MS', 1_000, 60_000],
    ['REMINDER_SCAN_INTERVAL_MS', 60_000, 3_600_000],
    ['AI_PLANNER_GLOBAL_DAILY_LIMIT', 1, 100],
  ] as const) {
    const raw = config[key];
    if (
      raw !== undefined &&
      ((typeof raw !== 'string' && typeof raw !== 'number') ||
        String(raw).trim() === '' ||
        !Number.isInteger(Number(raw)) ||
        Number(raw) < minimum ||
        Number(raw) > maximum)
    ) {
      errors.push(
        `${key} must be an integer between ${minimum} and ${maximum}`,
      );
    }
  }

  // Trusted proxy — only set when running behind a trusted reverse proxy.
  // Accepts: loopback, 127.0.0.1, ::ffff:127.0.0.1, or a comma-separated
  // list of IP addresses/CIDR ranges. Never wildcard ('*') or 'true'
  // (Express interprets 'true' as trusting every proxy hop).
  const trustProxy = config.TRUST_PROXY;

  if (trustProxy !== undefined && typeof trustProxy !== 'string') {
    errors.push('TRUST_PROXY must be a string when provided');
  } else if (typeof trustProxy === 'string') {
    const raw = trustProxy.trim();

    if (raw === '') {
      errors.push('TRUST_PROXY must not be empty when provided');
    } else if (
      raw !== 'loopback' &&
      raw !== '127.0.0.1' &&
      raw !== '::ffff:127.0.0.1' &&
      !raw.split(',').every((part) => {
        const p = part.trim();
        if (p === '' || p === '*') return false;
        return isValidTrustedProxyAddress(p);
      })
    ) {
      errors.push(
        'TRUST_PROXY must be loopback, 127.0.0.1, ::ffff:127.0.0.1, or a comma-separated list of IP addresses/CIDR ranges',
      );
    }
  }

  // Node environment
  const nodeEnv = config.NODE_ENV;

  if (
    nodeEnv !== undefined &&
    (typeof nodeEnv !== 'string' || !NODE_ENVS.includes(nodeEnv))
  ) {
    errors.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}`);
  }

  // Refresh-token TTL
  const refreshTokenTtl = config.REFRESH_TOKEN_TTL_DAYS;

  if (refreshTokenTtl !== undefined) {
    const days = Number(refreshTokenTtl);

    if (
      (typeof refreshTokenTtl !== 'string' &&
        typeof refreshTokenTtl !== 'number') ||
      String(refreshTokenTtl).trim() === '' ||
      !Number.isSafeInteger(days) ||
      days <= 0
    ) {
      errors.push('REFRESH_TOKEN_TTL_DAYS must be a positive integer');
    }
  }

  // JWT access-token expiry
  const accessTokenExpiresIn = config.JWT_ACCESS_EXPIRES_IN;

  if (accessTokenExpiresIn !== undefined) {
    if (
      typeof accessTokenExpiresIn !== 'string' ||
      !/^\d+(?:\.\d+)?\s*(?:ms|s|m|h|d|w|y)$/.test(
        accessTokenExpiresIn.trim(),
      ) ||
      Number.parseFloat(accessTokenExpiresIn) <= 0
    ) {
      errors.push(
        'JWT_ACCESS_EXPIRES_IN must be a positive duration such as 15m, 1h, or 7d',
      );
    }
  }

  errors.push(...validateAssistantEnvironment(config));
  const workflowEnabled = config.WORKFLOW_AUTOMATION_ENABLED;

  if (
    workflowEnabled !== undefined &&
    workflowEnabled !== 'true' &&
    workflowEnabled !== 'false'
  ) {
    errors.push('WORKFLOW_AUTOMATION_ENABLED must be true or false');
  }

  errors.push(...validateGitHubIntegrationEnvironment(config));
  errors.push(...validateGitHubWebhookEnvironment(config));

  // Report all validation errors together
  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n- ${errors.join('\n- ')}`,
    );
  }

  return config;
}

export function validateApiEnv(config: Record<string, unknown>) {
  return validateEnv(config, 'api');
}

export function validateWorkerEnv(config: Record<string, unknown>) {
  return validateEnv(config, 'worker');
}

/**
 * The private verifier intentionally receives neither API JWT material nor the
 * outbound n8n/Gemini credentials. Keep this validator narrow so deployment
 * configuration can enforce that process boundary.
 */
export function validateVerifierEnv(config: Record<string, unknown>) {
  const errors: string[] = [];
  for (const key of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED'] as const) {
    if (typeof config[key] !== 'string' || String(config[key]).trim() === '') {
      errors.push(`${key} is required`);
    }
  }
  if (!NODE_ENVS.includes(String(config.NODE_ENV))) {
    errors.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}`);
  }
  if (config.AI_PLANNER_PROVIDER !== 'n8n') {
    errors.push('AI_PLANNER_PROVIDER must be n8n for the verifier');
  }
  if (
    config.NODE_ENV === 'production' &&
    config.AI_N8N_PRODUCTION_ENABLED !== 'true'
  ) {
    errors.push('Production n8n requires AI_N8N_PRODUCTION_ENABLED=true');
  }
  if (
    config.NODE_ENV !== 'production' &&
    config.AI_N8N_PRODUCTION_ENABLED === 'true'
  ) {
    errors.push('AI_N8N_PRODUCTION_ENABLED may be true only in production');
  }
  if (
    config.AI_N8N_GENERAL_PLANNING !== undefined &&
    config.AI_N8N_GENERAL_PLANNING !== 'true' &&
    config.AI_N8N_GENERAL_PLANNING !== 'false'
  ) {
    errors.push('AI_N8N_GENERAL_PLANNING must be true or false');
  }
  const hmacSecret = config.AI_N8N_HMAC_SECRET;
  const verifierSecret = config.AI_N8N_INTERNAL_VERIFY_SECRET;
  for (const [key, value] of [
    ['AI_N8N_HMAC_SECRET', hmacSecret],
    ['AI_N8N_INTERNAL_VERIFY_SECRET', verifierSecret],
  ] as const) {
    if (
      typeof value !== 'string' ||
      value.length < 32 ||
      containsAsciiControl(value, true)
    )
      errors.push(`${key} must be at least 32 non-whitespace characters`);
  }
  if (
    typeof hmacSecret === 'string' &&
    typeof verifierSecret === 'string' &&
    hmacSecret === verifierSecret
  )
    errors.push(
      'AI_N8N_HMAC_SECRET and AI_N8N_INTERNAL_VERIFY_SECRET must be different',
    );

  const bindHost = config.AI_N8N_VERIFIER_BIND_HOST;
  if (
    typeof bindHost !== 'string' ||
    !isPrivateBindHost(bindHost) ||
    (config.NODE_ENV === 'production' && bindHost === '0.0.0.0')
  ) {
    errors.push(
      'AI_N8N_VERIFIER_BIND_HOST must be a private IPv4 bind address',
    );
  }
  const port = Number(config.AI_N8N_VERIFIER_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('AI_N8N_VERIFIER_PORT must be an integer between 1 and 65535');
  }
  const redisPort = config.REDIS_PORT;
  if (
    redisPort !== undefined &&
    (!Number.isInteger(Number(redisPort)) ||
      Number(redisPort) < 1 ||
      Number(redisPort) > 65535)
  )
    errors.push('REDIS_PORT must be an integer between 1 and 65535');

  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n- ${errors.join('\n- ')}`,
    );
  }
  return config;
}
import {
  parseIpAllowlist,
  parseN8nOrigins,
  validateProductionN8nUrl,
} from '../ai-planning/ai-planning-endpoint-security.js';
