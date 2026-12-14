import { describe, expect, it } from 'vitest';
import express from 'express';
import { isValidTrustedProxyAddress } from './trusted-proxy.js';

describe('Trusted proxy security edge cases', () => {
  it.each([
    '::ffff:0.0.0.0/96',
    '::ffff:10.0.0.0/8',
    '0:0:0:0:0:ffff:0:0/96',
    '0:0:0:0:0:0:0:0',
    '::ffff:0.0.0.0',
    '::ffff:0:0',
  ])('rejects unsafe address %s', (value) => {
    expect(isValidTrustedProxyAddress(value)).toBe(false);
  });

  it.each([
    '10.0.0.0/8',
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.0/104',
  ])('accepts valid address %s', (value) => {
    expect(isValidTrustedProxyAddress(value)).toBe(true);
  });

  it('does not trust arbitrary IPv4 through a native IPv6 subnet', () => {
    const app = express();
    app.set('trust proxy', ['::/1']);

    const trust = app.get('trust proxy fn') as
      (ip: string, hop: number) => boolean;

    expect(trust('203.0.113.10', 0)).toBe(false);
  });
});
