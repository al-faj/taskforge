import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiPlanningJobAction } from '@prisma/client';
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  AI_N8N_MAX_BODY_BYTES,
  AI_N8N_MAX_ENVELOPE_BYTES,
  AI_N8N_NONCE_TTL_MS,
  AI_N8N_SIGNATURE_MAX_AGE_MS,
  AI_N8N_WEBHOOK_PATH,
  AI_SYNTHETIC_REQUIREMENT,
} from './ai-planning.constants.js';
import { AiPlanningRedisService } from './ai-planning-redis.service.js';
import type { AiProviderInput } from './ai-planning-provider.js';
import { emptyPlannerDocument } from './planner-document.js';

import { validateProviderInput } from './ai-planning-provider-validation.js';

export type AiSignedEnvelope = {
  timestamp: string;
  nonce: string;
  signature: string;
  body: string;
};

const TIMESTAMP_PATTERN = /^\d{13}$/;
const NONCE_PATTERN = /^[0-9a-f]{32}$/;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === [...expected].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)[index])
  );
}

export function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite JSON number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (record(value)) {
    return `{${Object.keys(value)
      .sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  throw new Error('Unsupported JSON value');
}

export function assertConfiguredProviderInput(
  input: unknown,
  generalPlanning = false,
): asserts input is AiProviderInput {
  if (!generalPlanning) {
    assertSyntheticProviderInput(input);
    return;
  }

  const validated = validateProviderInput(input);

  if (canonicalJson(validated) !== canonicalJson(input)) {
    throw new Error('Invalid AI planning provider input');
  }
}

export function assertSyntheticProviderInput(
  input: unknown,
): asserts input is AiProviderInput {
  if (
    !record(input) ||
    !exactKeys(input, [
      'action',
      'requirements',
      'instruction',
      'baseDocument',
    ]) ||
    input.action !== AiPlanningJobAction.GENERATE ||
    input.requirements !== AI_SYNTHETIC_REQUIREMENT ||
    input.instruction !== null ||
    canonicalJson(input.baseDocument) !== canonicalJson(emptyPlannerDocument())
  ) {
    throw new Error(
      'Real AI provider accepts only the approved synthetic demonstration',
    );
  }
}

export function signaturePayload(
  method: string,
  logicalPath: string,
  timestamp: string,
  nonce: string,
  decodedBody: Buffer,
): string {
  const bodyHash = createHash('sha256').update(decodedBody).digest('hex');
  return [method, logicalPath, timestamp, nonce, bodyHash]
    .map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`)
    .join('|');
}

export function createSignedEnvelope(
  input: AiProviderInput,
  secret: string,
  now = Date.now(),
  nonce = randomBytes(16).toString('hex'),
  generalPlanning = false,
): AiSignedEnvelope {
  assertConfiguredProviderInput(input, generalPlanning);
  const timestamp = String(now);
  if (!TIMESTAMP_PATTERN.test(timestamp) || !NONCE_PATTERN.test(nonce)) {
    throw new Error('Invalid signed envelope metadata');
  }
  const decodedBody = Buffer.from(canonicalJson(input), 'utf8');
  if (decodedBody.byteLength > AI_N8N_MAX_BODY_BYTES) {
    throw new Error('AI provider request is too large');
  }
  const signature = createHmac('sha256', secret)
    .update(
      signaturePayload(
        'POST',
        AI_N8N_WEBHOOK_PATH,
        timestamp,
        nonce,
        decodedBody,
      ),
    )
    .digest('hex');
  return {
    timestamp,
    nonce,
    signature,
    body: decodedBody.toString('base64'),
  };
}

function secretMatches(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function invalid(): never {
  throw new UnauthorizedException('AI planning verification failed');
}

@Injectable()
export class AiPlanningWebhookSecurityService {
  constructor(
    private readonly config: ConfigService,
    private readonly redis: AiPlanningRedisService,
  ) {}

  async verify(
    authorization: string | undefined,
    value: unknown,
    now = Date.now(),
  ): Promise<{ authorized: true; input: AiProviderInput }> {
    const internalSecret = this.config.get<string>(
      'AI_N8N_INTERNAL_VERIFY_SECRET',
    );
    const webhookSecret = this.config.get<string>('AI_N8N_HMAC_SECRET');
    const bearerPrefix = 'Bearer ';
    if (
      !internalSecret ||
      !webhookSecret ||
      !authorization?.startsWith(bearerPrefix) ||
      !secretMatches(authorization.slice(bearerPrefix.length), internalSecret)
    ) {
      invalid();
    }
    if (
      !record(value) ||
      !exactKeys(value, ['timestamp', 'nonce', 'signature', 'body'])
    ) {
      invalid();
    }
    const { timestamp, nonce, signature, body } = value;
    if (
      typeof timestamp !== 'string' ||
      typeof nonce !== 'string' ||
      typeof signature !== 'string' ||
      typeof body !== 'string' ||
      !TIMESTAMP_PATTERN.test(timestamp) ||
      !NONCE_PATTERN.test(nonce) ||
      !SIGNATURE_PATTERN.test(signature) ||
      body.length > AI_N8N_MAX_ENVELOPE_BYTES ||
      body.length === 0 ||
      !BASE64_PATTERN.test(body)
    ) {
      invalid();
    }
    const timestampNumber = Number(timestamp);
    if (
      !Number.isSafeInteger(timestampNumber) ||
      Math.abs(now - timestampNumber) > AI_N8N_SIGNATURE_MAX_AGE_MS
    ) {
      invalid();
    }
    const decodedBody = Buffer.from(body, 'base64');
    if (
      decodedBody.byteLength > AI_N8N_MAX_BODY_BYTES ||
      decodedBody.toString('base64') !== body
    ) {
      invalid();
    }
    const expectedSignature = createHmac('sha256', webhookSecret)
      .update(
        signaturePayload(
          'POST',
          AI_N8N_WEBHOOK_PATH,
          timestamp,
          nonce,
          decodedBody,
        ),
      )
      .digest();
    const suppliedSignature = Buffer.from(signature, 'hex');
    if (!timingSafeEqual(suppliedSignature, expectedSignature)) invalid();

    let parsed: unknown;
    try {
      parsed = JSON.parse(decodedBody.toString('utf8')) as unknown;
      if (
        Buffer.from(canonicalJson(parsed), 'utf8').compare(decodedBody) !== 0
      ) {
        invalid();
      }
      assertConfiguredProviderInput(
        parsed,
        this.config.get<string>('AI_N8N_GENERAL_PLANNING') === 'true',
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      invalid();
    }

    let consumed: boolean;
    try {
      consumed = await this.redis.consumeNonce(nonce, AI_N8N_NONCE_TTL_MS);
    } catch {
      invalid();
    }
    if (!consumed) invalid();
    return { authorized: true, input: parsed as AiProviderInput };
  }
}
