import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request } from 'node:https';
import {
  AI_N8N_MAX_RESPONSE_BYTES,
  AI_N8N_WEBHOOK_PATH,
} from './ai-planning.constants.js';

type IpFamily = 4 | 6;

type Cidr = {
  family: IpFamily;
  network: bigint;
  prefix: number;
};

function ipv4ToBigInt(address: string): bigint {
  return address
    .split('.')
    .reduce((value, octet) => (value << 8n) | BigInt(Number(octet)), 0n);
}

function ipv6ToBigInt(address: string): bigint {
  const [leftText, rightText] = address.toLowerCase().split('::');
  if (address.split('::').length > 2) throw new Error('Invalid IP allowlist');
  const parse = (part: string | undefined): number[] => {
    if (!part) return [];
    return part.split(':').flatMap((group) => {
      if (group.includes('.')) {
        const value = ipv4ToBigInt(group);
        return [Number((value >> 16n) & 0xffffn), Number(value & 0xffffn)];
      }
      if (!/^[0-9a-f]{1,4}$/.test(group))
        throw new Error('Invalid IP allowlist');
      return [Number.parseInt(group, 16)];
    });
  };
  const left = parse(leftText);
  const right = parse(rightText);
  const omitted = 8 - left.length - right.length;
  if (
    (address.includes('::') && omitted < 1) ||
    (!address.includes('::') && omitted !== 0)
  ) {
    throw new Error('Invalid IP allowlist');
  }
  return [
    ...left,
    ...Array.from({ length: omitted }, () => 0),
    ...right,
  ].reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

function addressToBigInt(address: string, family: IpFamily): bigint {
  return family === 4 ? ipv4ToBigInt(address) : ipv6ToBigInt(address);
}

export function parseIpAllowlist(value: string): Cidr[] {
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.length === 0 || entries.some((entry) => entry === '')) {
    throw new Error('Invalid IP allowlist');
  }
  return entries.map((entry) => {
    const [address, prefixText, extra] = entry.split('/');
    const parsedFamily = isIP(address ?? '');
    const family: IpFamily | 0 =
      parsedFamily === 4 || parsedFamily === 6 ? parsedFamily : 0;
    const maximum = family === 4 ? 32 : family === 6 ? 128 : 0;
    const prefix = Number(prefixText);
    if (
      extra !== undefined ||
      maximum === 0 ||
      !Number.isInteger(prefix) ||
      prefix < 0 ||
      prefix > maximum ||
      (family === 4 && prefix < 24) ||
      (family === 6 && prefix < 64)
    ) {
      throw new Error('Invalid IP allowlist');
    }
    if (family === 0) throw new Error('Invalid IP allowlist');
    const bits = BigInt(maximum - prefix);
    const raw = addressToBigInt(address!, family);
    const network = bits === 0n ? raw : (raw >> bits) << bits;
    if (network !== raw) throw new Error('Invalid IP allowlist');
    return { family, network, prefix };
  });
}

export function isAllowedIp(address: string, cidrs: readonly Cidr[]): boolean {
  const family = isIP(address) as IpFamily | 0;
  if (family === 0) return false;
  const raw = addressToBigInt(address, family);
  const maximum = family === 4 ? 32 : 128;
  const matchesPrefix = (network: bigint, prefix: number) => {
    const bits = BigInt(maximum - prefix);
    return (raw >> bits) << bits === network;
  };
  const forbidden =
    family === 4
      ? matchesPrefix(ipv4ToBigInt('0.0.0.0'), 8) ||
        matchesPrefix(ipv4ToBigInt('127.0.0.0'), 8) ||
        matchesPrefix(ipv4ToBigInt('169.254.0.0'), 16) ||
        matchesPrefix(ipv4ToBigInt('224.0.0.0'), 4) ||
        matchesPrefix(ipv4ToBigInt('240.0.0.0'), 4)
      : raw === 0n ||
        raw === 1n ||
        raw >> 118n === ipv6ToBigInt('fe80::') >> 118n ||
        raw >> 120n === ipv6ToBigInt('ff00::') >> 120n ||
        raw >> 32n === ipv6ToBigInt('::ffff:0:0') >> 32n;
  if (forbidden) return false;
  return cidrs.some((cidr) => {
    if (cidr.family !== family) return false;
    const bits = BigInt(maximum - cidr.prefix);
    return (bits === 0n ? raw : (raw >> bits) << bits) === cidr.network;
  });
}

export function parseN8nOrigins(value: string): string[] {
  const origins = value.split(',').map((entry) => entry.trim());
  if (origins.length === 0 || origins.some((entry) => entry === '')) {
    throw new Error('Invalid n8n origin allowlist');
  }
  const normalized = origins.map((entry) => {
    const url = new URL(entry);
    if (
      url.protocol !== 'https:' ||
      url.origin !== entry ||
      url.username ||
      url.password ||
      isIP(url.hostname) !== 0 ||
      !url.hostname
        .split('.')
        .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    )
      throw new Error('Invalid n8n origin allowlist');
    return url.origin;
  });
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('Invalid n8n origin allowlist');
  }
  return normalized;
}

export function validateProductionN8nUrl(
  value: string,
  originAllowlist: string,
): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.pathname !== AI_N8N_WEBHOOK_PATH ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    isIP(url.hostname) !== 0 ||
    !parseN8nOrigins(originAllowlist).includes(url.origin)
  )
    throw new Error('Invalid production n8n webhook URL');
  return url;
}

async function resolvePinnedAddress(hostname: string, ipAllowlist: string) {
  const allowed = parseIpAllowlist(ipAllowlist);
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => !isAllowedIp(address, allowed))
  )
    throw new Error('AI provider endpoint resolution is not allowed');
  return addresses[0]!;
}

export async function postPinnedN8nJson(options: {
  url: URL;
  originAllowlist: string;
  ipAllowlist: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}): Promise<unknown> {
  const url = validateProductionN8nUrl(
    options.url.toString(),
    options.originAllowlist,
  );
  const pinned = await resolvePinnedAddress(url.hostname, options.ipAllowlist);

  return new Promise((resolve, reject) => {
    const client = request(
      url,
      {
        method: 'POST',
        agent: false,
        rejectUnauthorized: true,
        headers: options.headers,
        signal: options.signal,
        lookup: (_hostname, lookupOptions, callback) => {
          if (
            lookupOptions &&
            typeof lookupOptions === 'object' &&
            lookupOptions.all
          ) {
            callback(null, [pinned]);
          } else {
            callback(null, pinned.address, pinned.family);
          }
        },
      },
      (response) => {
        const contentType = response.headers['content-type']
          ?.split(';', 1)[0]
          ?.trim();
        const declared = Number(response.headers['content-length']);
        if (
          response.statusCode === undefined ||
          response.statusCode < 200 ||
          response.statusCode >= 300 ||
          contentType !== 'application/json' ||
          (Number.isFinite(declared) && declared > AI_N8N_MAX_RESPONSE_BYTES)
        ) {
          response.resume();
          reject(new Error('AI provider request failed'));
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        response.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > AI_N8N_MAX_RESPONSE_BYTES) {
            response.destroy(new Error('Invalid AI provider response'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve(
              JSON.parse(
                Buffer.concat(chunks, length).toString('utf8'),
              ) as unknown,
            );
          } catch {
            reject(new Error('Invalid AI provider response'));
          }
        });
      },
    );
    client.on('error', reject);
    client.end(options.body);
  });
}
