import { describe, expect, it } from 'vitest';
import {
  isCurrentPacificQuotaBucket,
  isSafePacificDispatchWindow,
  isN8nEnabled,
  pacificBucketStart,
} from './ai-planning.constants.js';

describe('n8n production gate', () => {
  it('requires an exact explicit gate only in production', () => {
    expect(isN8nEnabled('n8n', 'test', undefined)).toBe(true);
    expect(isN8nEnabled('n8n', 'development', undefined)).toBe(true);
    expect(isN8nEnabled('n8n', 'production', undefined)).toBe(false);
    expect(isN8nEnabled('n8n', 'production', 'false')).toBe(false);
    expect(isN8nEnabled('n8n', 'production', 'TRUE')).toBe(false);
    expect(isN8nEnabled('n8n', 'production', 'true')).toBe(true);
    expect(isN8nEnabled('mock', 'production', 'true')).toBe(false);
  });
});

describe('Pacific provider quota day', () => {
  it('uses America/Los_Angeles midnight in winter and summer', () => {
    expect(
      pacificBucketStart(new Date('2026-01-15T12:00:00.000Z')).toISOString(),
    ).toBe('2026-01-15T08:00:00.000Z');
    expect(
      pacificBucketStart(new Date('2026-07-15T12:00:00.000Z')).toISOString(),
    ).toBe('2026-07-15T07:00:00.000Z');
  });

  it('rolls over at Pacific midnight rather than UTC midnight', () => {
    expect(
      pacificBucketStart(new Date('2026-07-04T06:59:59.999Z')).toISOString(),
    ).toBe('2026-07-03T07:00:00.000Z');
    expect(
      pacificBucketStart(new Date('2026-07-04T07:00:00.000Z')).toISOString(),
    ).toBe('2026-07-04T07:00:00.000Z');
  });

  it('accounts for the DST fall-back transition', () => {
    expect(
      pacificBucketStart(new Date('2026-11-01T07:30:00.000Z')).toISOString(),
    ).toBe('2026-11-01T07:00:00.000Z');
    expect(
      pacificBucketStart(new Date('2026-11-02T08:30:00.000Z')).toISOString(),
    ).toBe('2026-11-02T08:00:00.000Z');
  });

  it('expires delayed jobs when Pacific midnight rolls over', () => {
    const reserved = new Date('2026-07-03T07:00:00.000Z');
    expect(
      isCurrentPacificQuotaBucket(
        reserved,
        new Date('2026-07-04T06:59:59.999Z'),
      ),
    ).toBe(true);
    expect(
      isCurrentPacificQuotaBucket(
        reserved,
        new Date('2026-07-04T07:00:00.000Z'),
      ),
    ).toBe(false);
  });
});

describe('Safe Pacific dispatch window', () => {
  it('blocks dispatch within two minutes of Pacific midnight', () => {
    const bucket = new Date('2026-07-03T07:00:00.000Z');

    expect(
      isSafePacificDispatchWindow(bucket, new Date('2026-07-04T06:57:59.999Z')),
    ).toBe(true);

    expect(
      isSafePacificDispatchWindow(bucket, new Date('2026-07-04T06:58:00.000Z')),
    ).toBe(false);

    expect(
      isSafePacificDispatchWindow(bucket, new Date('2026-07-04T07:00:00.000Z')),
    ).toBe(false);
  });

  it('uses the correct midnight in winter', () => {
    const bucket = new Date('2026-01-15T08:00:00.000Z');

    expect(
      isSafePacificDispatchWindow(bucket, new Date('2026-01-16T07:59:00.000Z')),
    ).toBe(false);
  });
});
