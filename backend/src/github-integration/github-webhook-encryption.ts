import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';

export interface GitHubPayloadContext {
  organizationId: string;
  deliveryId: string;
  eventName: string;
}

interface EncryptedBlock {
  nonce: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
}

export interface EncryptedGitHubPayload {
  version: 1;
  keyId: string;
  wrappedKey: EncryptedBlock;
  payload: EncryptedBlock;
}

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function validateKey(key: Buffer, keyId: string): void {
  if (
    !Buffer.isBuffer(key) ||
    key.length !== KEY_BYTES ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(keyId)
  ) {
    throw new Error('Invalid GitHub encryption configuration');
  }
}

function associatedData(
  context: GitHubPayloadContext,
  keyId: string,
  purpose: string,
): Buffer {
  return Buffer.from(JSON.stringify([
    'taskforge-github-webhook-v1',
    keyId,
    purpose,
    context.organizationId,
    context.deliveryId,
    context.eventName,
  ]));
}

function encryptBlock(
  plaintext: Buffer,
  key: Buffer,
  aad: Buffer,
): EncryptedBlock {
  const nonce = randomBytes(NONCE_BYTES);

  const cipher = createCipheriv(
    ALGORITHM, key, nonce,
    { authTagLength: TAG_BYTES },
  );

  cipher.setAAD(aad);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
  ]);

  return {
    nonce,
    ciphertext,
    tag: cipher.getAuthTag(),
  };
}

function decryptBlock(
  block: EncryptedBlock,
  key: Buffer,
  aad: Buffer,
): Buffer {
  if (
    block.nonce.length !== NONCE_BYTES ||
    block.tag.length !== TAG_BYTES
  ) {
    throw new Error('Invalid encrypted block');
  }

  const decipher = createDecipheriv(
    ALGORITHM, key, block.nonce,
    { authTagLength: TAG_BYTES },
  );

  decipher.setAAD(aad);
  decipher.setAuthTag(block.tag);

  return Buffer.concat([
    decipher.update(block.ciphertext),
    decipher.final(),
  ]);
}

export function encryptGitHubPayload(
  raw: Buffer,
  masterKey: Buffer,
  keyId: string,
  context: GitHubPayloadContext,
): EncryptedGitHubPayload {
  validateKey(masterKey, keyId);

  const dataKey = randomBytes(KEY_BYTES);

  try {
    return {
      version: 1,
      keyId,
      wrappedKey: encryptBlock(
        dataKey,
        masterKey,
        associatedData(context, keyId, 'key'),
      ),
      payload: encryptBlock(
        raw,
        dataKey,
        associatedData(context, keyId, 'payload'),
      ),
    };
  } catch {
    throw new Error('GitHub payload encryption failed');
  } finally {
    dataKey.fill(0);
  }
}

export function decryptGitHubPayload(
  envelope: EncryptedGitHubPayload,
  masterKey: Buffer,
  context: GitHubPayloadContext,
): Buffer {
  let dataKey: Buffer | undefined;

  try {
    validateKey(masterKey, envelope.keyId);

    if (envelope.version !== 1) {
      throw new Error('Invalid encryption version');
    }

    dataKey = decryptBlock(
      envelope.wrappedKey,
      masterKey,
      associatedData(context, envelope.keyId, 'key'),
    );

    if (dataKey.length !== KEY_BYTES) {
      throw new Error('Invalid data key');
    }

    return decryptBlock(
      envelope.payload,
      dataKey,
      associatedData(context, envelope.keyId, 'payload'),
    );
  } catch {
    throw new Error('GitHub payload decryption failed');
  } finally {
    dataKey?.fill(0);
  }
}
