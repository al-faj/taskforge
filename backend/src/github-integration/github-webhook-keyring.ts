import {
  encryptGitHubPayload,
  decryptGitHubPayload,
  type GitHubPayloadContext,
} from './github-webhook-encryption.js';

export const GITHUB_WEBHOOK_EVENT = 'GITHUB_WEBHOOK_RECEIVED';

export const MAX_WEBHOOK_BYTES = 1024 * 1024;

export interface GitHubWebhookKeyring {
  activeId: string;
  keys: Map<string, Buffer>;
}

function invalidConfiguration(): never {
  throw new Error('Invalid GitHub webhook encryption configuration');
}

export function parseGitHubWebhookKeyring(
  activeId: unknown,
  encodedKeys: unknown,
): GitHubWebhookKeyring {
  if (
    typeof activeId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(activeId) ||
    typeof encodedKeys !== 'string' ||
    encodedKeys.length > 4096
  ) {
    return invalidConfiguration();
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(encodedKeys) as unknown;
  } catch {
    return invalidConfiguration();
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length < 1 ||
    parsed.length > 8
  ) {
    return invalidConfiguration();
  }

  const keys = new Map<string, Buffer>();
  const usedKeys = new Set<string>();

  for (const entry of parsed as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      return invalidConfiguration();
    }

    const [id, encoded] = entry as unknown[];

    if (
      typeof id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
      typeof encoded !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=$/.test(encoded) ||
      keys.has(id) ||
      usedKeys.has(encoded)
    ) {
      return invalidConfiguration();
    }

    const key = Buffer.from(encoded, 'base64');

    if (
      key.length !== 32 ||
      key.toString('base64') !== encoded
    ) {
      return invalidConfiguration();
    }

    keys.set(id, key);
    usedKeys.add(encoded);
  }

  if (!keys.has(activeId)) {
    return invalidConfiguration();
  }

  return { activeId, keys };
}

export function validateGitHubWebhookEnvironment(
  config: Record<string, unknown>,
): string[] {
  const enabled = config.GITHUB_WEBHOOK_ENABLED;

  if (
    enabled !== undefined &&
    enabled !== 'true' &&
    enabled !== 'false'
  ) {
    return ['GITHUB_WEBHOOK_ENABLED must be true or false'];
  }

  if (enabled !== 'true') return [];

  if (config.GITHUB_INTEGRATION_ENABLED !== 'true') {
    return ['GitHub webhook requires GitHub integration'];
  }

  try {
    parseGitHubWebhookKeyring(
      config.GITHUB_WEBHOOK_ACTIVE_KEY_ID,
      config.GITHUB_WEBHOOK_ENCRYPTION_KEYS,
    );

    return [];
  } catch {
    return ['Invalid GitHub webhook encryption configuration'];
  }
}

// Version + wrapped nonce/tag/key + payload nonce/tag.
const ENVELOPE_OVERHEAD = 89;

export function sealGitHubWebhook(
  raw: unknown,
  ring: GitHubWebhookKeyring,
  context: GitHubPayloadContext,
): { keyId: string; bytes: Buffer } {
  if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw) || raw.byteLength < 1 || raw.byteLength > MAX_WEBHOOK_BYTES) {
    throw new Error('Invalid GitHub webhook payload size');
  }

  const key = ring.keys.get(ring.activeId);

  if (!key) return invalidConfiguration();

  const envelope = encryptGitHubPayload(
    raw, key, ring.activeId, context,
  );

  return {
    keyId: envelope.keyId,
    bytes: Buffer.concat([
      Buffer.from([1]),
      envelope.wrappedKey.nonce,
      envelope.wrappedKey.tag,
      envelope.wrappedKey.ciphertext,
      envelope.payload.nonce,
      envelope.payload.tag,
      envelope.payload.ciphertext,
    ]),
  };
}

export function openGitHubWebhook(
  bytes: Buffer,
  keyId: string,
  ring: GitHubWebhookKeyring,
  context: GitHubPayloadContext,
): Buffer {
  const key = ring.keys.get(keyId);

  if (
    !key ||
    bytes.length <= ENVELOPE_OVERHEAD ||
    bytes.length > MAX_WEBHOOK_BYTES + ENVELOPE_OVERHEAD ||
    bytes[0] !== 1
  ) {
    throw new Error('GitHub payload decryption failed');
  }

  return decryptGitHubPayload({
    version: 1,
    keyId,
    wrappedKey: {
      nonce: bytes.subarray(1, 13),
      tag: bytes.subarray(13, 29),
      ciphertext: bytes.subarray(29, 61),
    },
    payload: {
      nonce: bytes.subarray(61, 73),
      tag: bytes.subarray(73, 89),
      ciphertext: bytes.subarray(89),
    },
  }, key, context);
}
