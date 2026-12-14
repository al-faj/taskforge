import { describe, expect, it } from 'vitest';
import { isValidTrustedProxyAddress } from './trusted-proxy.js';

describe('Trusted proxy security', () => {
  it.each([
    '127.0.0.1',
    '172.20.0.2',
    '10.0.0.0/24',
    '192.168.0.0/16',
    '::1',
    '::ffff:127.0.0.1',
    'fd00::/64',
  ])('accepts valid address %s', (value) => {
    expect(isValidTrustedProxyAddress(value)).toBe(true);
  });

  it.each([
    'true',
    '*',
    '',
    '0.0.0.0',
    '::',
    '0.0.0.0/0',
    '::/0',
    '999.999.999.999',
    '127.0.0.1/33',
    '::1/129',
    '10.0.0.0/-1',
    '10.0.0.0/',
    '10.0.0.0/24/24',
    '127.0.0.1/abc',
    '127.0.0.1:3000',
    'fe80::1%eth0',
  ])('rejects unsafe address %s', (value) => {
    expect(isValidTrustedProxyAddress(value)).toBe(false);
  });
});
