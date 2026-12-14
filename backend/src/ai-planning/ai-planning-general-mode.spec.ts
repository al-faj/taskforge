import { describe, expect, it } from 'vitest';
import { AiPlanningJobAction } from '@prisma/client';
import {
  assertConfiguredProviderInput,
  createSignedEnvelope,
  canonicalJson,
} from './ai-planning-webhook-security.js';
import { emptyPlannerDocument } from './planner-document.js';
import { AI_SYNTHETIC_REQUIREMENT } from './ai-planning.constants.js';

const input = {
  action: AiPlanningJobAction.GENERATE,
  requirements: 'Organize a university research conference',
  instruction: null,
  baseDocument: emptyPlannerDocument(),
};

describe('General-purpose AI provider security', () => {
  it('rejects arbitrary requirements by default', () => {
    expect(() => assertConfiguredProviderInput(input))
      .toThrow('approved synthetic demonstration');
  });

  it('rejects arbitrary requirements when explicitly disabled', () => {
    expect(() => assertConfiguredProviderInput(input, false))
      .toThrow();
  });

  it('preserves the existing synthetic demonstration', () => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      requirements: AI_SYNTHETIC_REQUIREMENT,
    })).not.toThrow();
  });

  it.each([
    'Build a medical chatbot',
    'Organize a research conference',
    'Plan a residential construction project',
    'Launch a marketing campaign',
    'Develop a financial management application',
  ])('accepts project requirements: %s', (requirements) => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      requirements,
    }, true)).not.toThrow();
  });

  it('rejects extra payload properties', () => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      organizationId: 'unexpected',
    }, true)).toThrow();
  });

  it('rejects unsupported actions', () => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      action: 'UNKNOWN',
    }, true)).toThrow();
  });

  it('rejects oversized project requirements', () => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      requirements: 'x'.repeat(3001),
    }, true)).toThrow();
  });

  it('rejects noncanonical requirements', () => {
    expect(() => assertConfiguredProviderInput({
      ...input,
      requirements: '  Plan a conference  ',
    }, true)).toThrow();
  });

  it('rejects unsigned-mode arbitrary envelope creation', () => {
    expect(() => createSignedEnvelope(
      input,
      'test-secret-only-not-for-production',
    )).toThrow();
  });

  it('creates a canonical signed general-purpose envelope', () => {
    const envelope = createSignedEnvelope(
      input,
      'test-secret-only-not-for-production',
      Date.now(),
      'a'.repeat(32),
      true,
    );

    expect(envelope.signature).toMatch(/^[a-f0-9]{64}$/);
    expect(envelope.nonce).toBe('a'.repeat(32));

    expect(
      Buffer.from(envelope.body, 'base64').toString('utf8'),
    ).toBe(canonicalJson(input));
  });

  it('rejects invalid input even when general planning is enabled', () => {
    expect(() => createSignedEnvelope(
      { ...input, requirements: '' },
      'test-secret-only-not-for-production',
      Date.now(),
      'b'.repeat(32),
      true,
    )).toThrow();
  });
});
