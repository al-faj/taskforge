import { describe, expect, it } from 'vitest';
import {
  isAllowedIp,
  parseIpAllowlist,
  parseN8nOrigins,
  postPinnedN8nJson,
  validateProductionN8nUrl,
} from './ai-planning-endpoint-security.js';

describe('production n8n endpoint security', () => {
  it('accepts only exact HTTPS origins and the fixed webhook path', () => {
    const origins = 'https://n8n.internal:5678,https://n8n-backup.internal';
    expect(parseN8nOrigins(origins)).toEqual([
      'https://n8n.internal:5678',
      'https://n8n-backup.internal',
    ]);
    expect(
      validateProductionN8nUrl(
        'https://n8n.internal:5678/webhook/taskforge-ai',
        origins,
      ).hostname,
    ).toBe('n8n.internal');

    for (const value of [
      'http://n8n.internal:5678',
      'https://*.internal:5678',
      'https://127.0.0.1:5678',
      'https://user:password@n8n.internal:5678',
      'https://n8n.internal:5678/path',
    ])
      expect(() => parseN8nOrigins(value)).toThrow();

    for (const value of [
      'https://n8n.internal:5678/webhook/other',
      'https://n8n.internal:5678/webhook/taskforge-ai?next=http://169.254.169.254',
      'https://evil.internal:5678/webhook/taskforge-ai',
    ])
      expect(() => validateProductionN8nUrl(value, origins)).toThrow();
  });

  it('matches only canonical explicitly allowed IP networks', () => {
    const allowed = parseIpAllowlist('10.44.0.10/32,fd00:44::/64');
    expect(isAllowedIp('10.44.0.10', allowed)).toBe(true);
    expect(isAllowedIp('10.44.0.11', allowed)).toBe(false);
    expect(isAllowedIp('169.254.169.254', allowed)).toBe(false);
    expect(isAllowedIp('fd00:44::25', allowed)).toBe(true);
    expect(isAllowedIp('::1', allowed)).toBe(false);
    expect(isAllowedIp('0:0:0:0:0:0:0:1', parseIpAllowlist('::/64'))).toBe(false);
    expect(isAllowedIp('0:0:0:0:0:0:0:0', parseIpAllowlist('::/64'))).toBe(false);

    expect(
      isAllowedIp('169.254.169.254', parseIpAllowlist('169.254.169.254/32')),
    ).toBe(false);

    for (const value of [
      '10.44.0.10',
      '10.44.0.1/24',
      '0.0.0.0/0,',
      '10.0.0.0/8',
      'fd00::/32',
      'bad/32',
    ]) {
      expect(() => parseIpAllowlist(value)).toThrow();
    }
  });

  it('fails closed before connecting when DNS resolves outside the IP allowlist', async () => {
    await expect(
      postPinnedN8nJson({
        url: new URL('https://localhost/webhook/taskforge-ai'),
        originAllowlist: 'https://localhost',
        ipAllowlist: '10.44.0.10/32',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('resolution is not allowed');
  });
});
