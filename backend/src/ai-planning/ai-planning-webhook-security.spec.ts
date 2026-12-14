import { ConfigService } from '@nestjs/config';
import { AiPlanningJobAction } from '@prisma/client';
import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AI_SYNTHETIC_REQUIREMENT } from './ai-planning.constants.js';
import {
  AiPlanningWebhookSecurityService,
  canonicalJson,
  createSignedEnvelope,
  signaturePayload,
} from './ai-planning-webhook-security.js';
import { emptyPlannerDocument } from './planner-document.js';

const webhookSecret = randomBytes(32).toString('hex');
const internalSecret = randomBytes(32).toString('hex');
const now = 1_799_000_000_000;
const input = {
  action: AiPlanningJobAction.GENERATE,
  requirements: AI_SYNTHETIC_REQUIREMENT,
  instruction: null,
  baseDocument: emptyPlannerDocument(),
};

function setup(
  consumeNonce = vi.fn().mockResolvedValue(true),
  generalPlanning = false,
) {
  const config = new ConfigService({
    AI_N8N_GENERAL_PLANNING: String(generalPlanning),
    AI_N8N_HMAC_SECRET: webhookSecret,
    AI_N8N_INTERNAL_VERIFY_SECRET: internalSecret,
  });
  const service = new AiPlanningWebhookSecurityService(config, {
    consumeNonce,
  } as never);
  return { service, consumeNonce };
}

describe('AI planning signed webhook verification', () => {
  it('returns exactly the authorized canonical input and consumes the nonce once', async () => {
    const { service, consumeNonce } = setup();
    const envelope = createSignedEnvelope(
      input,
      webhookSecret,
      now,
      '0123456789abcdef0123456789abcdef',
    );

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).resolves.toEqual({ authorized: true, input });
    expect(consumeNonce).toHaveBeenCalledOnce();
  });

  it('rejects an invalid signature before nonce consumption', async () => {
    const { service, consumeNonce } = setup();
    const envelope = createSignedEnvelope(input, webhookSecret, now);
    envelope.signature = `${envelope.signature.slice(0, -1)}${
      envelope.signature.endsWith('0') ? '1' : '0'
    }`;

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).rejects.toThrow('verification failed');
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it('atomically rejects replayed envelopes, including concurrent verification', async () => {
    const consumed = new Set<string>();
    const consumeNonce = vi.fn(async (nonce: string) => {
      await Promise.resolve();
      if (consumed.has(nonce)) return false;
      consumed.add(nonce);
      return true;
    });
    const { service } = setup(consumeNonce);
    const envelope = createSignedEnvelope(input, webhookSecret, now);
    const results = await Promise.allSettled([
      service.verify(`Bearer ${internalSecret}`, envelope, now),
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('rejects expired and future-dated timestamps', async () => {
    const { service } = setup();
    for (const timestamp of [now - 300_001, now + 300_001]) {
      const envelope = createSignedEnvelope(input, webhookSecret, timestamp);
      await expect(
        service.verify(`Bearer ${internalSecret}`, envelope, now),
      ).rejects.toThrow('verification failed');
    }
  });

  it.each([
    {
      timestamp: now,
      nonce: '0'.repeat(32),
      signature: '0'.repeat(64),
      body: 'e30=',
    },
    {
      timestamp: String(now),
      nonce: 'A'.repeat(32),
      signature: '0'.repeat(64),
      body: 'e30=',
    },
    {
      timestamp: String(now),
      nonce: '0'.repeat(31),
      signature: '0'.repeat(64),
      body: 'e30=',
    },
    {
      timestamp: String(now),
      nonce: '0'.repeat(32),
      signature: '0'.repeat(63),
      body: 'e30=',
    },
    {
      timestamp: String(now),
      nonce: '0'.repeat(32),
      signature: '0'.repeat(64),
      body: 'not-base64',
    },
  ])(
    'rejects malformed envelopes without consuming a nonce',
    async (envelope) => {
      const { service, consumeNonce } = setup();
      await expect(
        service.verify(`Bearer ${internalSecret}`, envelope, now),
      ).rejects.toThrow('verification failed');
      expect(consumeNonce).not.toHaveBeenCalled();
    },
  );

  it('rejects signed but non-canonical JSON and the wrong internal secret', async () => {
    const { service, consumeNonce } = setup();
    const decoded = Buffer.from(JSON.stringify(input, null, 2), 'utf8');
    const timestamp = String(now);
    const nonce = 'abcdef0123456789abcdef0123456789';
    const envelope = {
      timestamp,
      nonce,
      body: decoded.toString('base64'),
      signature: createHmac('sha256', webhookSecret)
        .update(
          signaturePayload(
            'POST',
            '/webhook/taskforge-ai',
            timestamp,
            nonce,
            decoded,
          ),
        )
        .digest('hex'),
    };
    expect(canonicalJson(input)).not.toBe(decoded.toString('utf8'));

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).rejects.toThrow('verification failed');
    await expect(
      service.verify(
        'Bearer wrong-secret',
        createSignedEnvelope(input, webhookSecret, now),
        now,
      ),
    ).rejects.toThrow('verification failed');
    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it('fails closed when nonce storage is unavailable', async () => {
    const { service } = setup(vi.fn().mockRejectedValue(new Error('offline')));
    await expect(
      service.verify(
        `Bearer ${internalSecret}`,
        createSignedEnvelope(input, webhookSecret, now),
        now,
      ),
    ).rejects.toThrow('verification failed');
  });
});

describe('General-purpose signed webhook verification', () => {
  const generalInput = {
    ...input,
    requirements: 'Organize a fictional research conference',
  };

  it('verifies canonical general-purpose payloads when enabled', async () => {
    const { service, consumeNonce } = setup(
      vi.fn().mockResolvedValue(true),
      true,
    );

    const envelope = createSignedEnvelope(
      generalInput,
      webhookSecret,
      now,
      randomBytes(16).toString('hex'),
      true,
    );

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).resolves.toEqual({
      authorized: true,
      input: generalInput,
    });

    expect(consumeNonce).toHaveBeenCalledOnce();
  });

  it('rejects correctly signed general payloads when disabled', async () => {
    const { service, consumeNonce } = setup();

    const envelope = createSignedEnvelope(
      generalInput,
      webhookSecret,
      now,
      randomBytes(16).toString('hex'),
      true,
    );

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).rejects.toThrow('verification failed');

    expect(consumeNonce).not.toHaveBeenCalled();
  });

  it('rejects tampered general-purpose payloads before nonce consumption', async () => {
    const { service, consumeNonce } = setup(
      vi.fn().mockResolvedValue(true),
      true,
    );

    const envelope = createSignedEnvelope(
      generalInput,
      webhookSecret,
      now,
      randomBytes(16).toString('hex'),
      true,
    );

    envelope.body = Buffer.from(canonicalJson({
      ...generalInput,
      requirements: 'Modified project requirements',
    })).toString('base64');

    await expect(
      service.verify(`Bearer ${internalSecret}`, envelope, now),
    ).rejects.toThrow('verification failed');

    expect(consumeNonce).not.toHaveBeenCalled();
  });
});
