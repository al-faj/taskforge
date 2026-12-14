import { isIP } from 'node:net';

/**
 * Validate explicit trusted proxy addresses.
 * Reject malformed addresses and catch-all CIDR ranges.
 */
export function isValidTrustedProxyAddress(value: string): boolean {
  const parts = value.split('/');

  if (parts.length > 2) return false;

  const address = parts[0]!;
  const family = isIP(address);

  if (family === 0 || address.includes('%')) return false;

  const canonical = family === 6
    ? new URL(`http://[${address}]/`).hostname
    : address;

  const mapped = canonical.startsWith('[::ffff:');

  if (parts.length === 1) {
    return canonical !== '0.0.0.0' &&
      canonical !== '[::]' &&
      canonical !== '[::ffff:0:0]';
  }

  const prefix = parts[1]!;

  if (!/^(0|[1-9][0-9]*)$/.test(prefix)) return false;

  const bits = Number(prefix);

  // Reject IPv4-mapped IPv6 CIDRs covering every IPv4 address.
  if (mapped && bits <= 96) return false;

  return Number.isInteger(bits) &&
    bits >= 1 &&
    bits <= (family === 4 ? 32 : 128);
}
