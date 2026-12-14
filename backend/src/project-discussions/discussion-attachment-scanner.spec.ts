import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanDiscussionAttachment } from './discussion-attachment-scanner.js';

async function withScanner(reply: string | null, run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'tf-scan-'));
  const path = join(directory, 'scan.sock');
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => { sockets.delete(socket); });
    socket.on('error', () => { socket.destroy(); });
    let data = Buffer.alloc(0);
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      if (data.length >= 21 && reply !== null) socket.end(reply);
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    await run(path);
  } finally {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>(resolve => { server.close(() => resolve()); });
    await rm(directory, { recursive: true, force: true });
  }
}

describe('attachment malware scanner transport', () => {
  it.each([
    ['stream: OK\0', 'clean'],
    ['stream: Test.Signature FOUND\0', 'infected'],
    ['stream: INSTREAM size limit exceeded. ERROR\0', 'unavailable'],
    ['stream: OK', 'unavailable'],
    ['stream: OK\0unexpected', 'unavailable'],
    ['x'.repeat(4097), 'unavailable'],
  ])('classifies only a complete bounded clamd response (%#)', async (response, expected) => {
    await withScanner(response, async path => {
      expect(await scanDiscussionAttachment(Buffer.from('abc'), path, 1000)).toBe(expected);
    });
  });
  it('fails closed on scanner timeout', async () => {
    await withScanner(null, async path => {
      expect(await scanDiscussionAttachment(Buffer.from('abc'), path, 50)).toBe('unavailable');
    });
  });
  it('fails closed on missing scanner and invalid input', async () => {
    expect(await scanDiscussionAttachment(Buffer.from('abc'), 'relative.sock')).toBe('unavailable');
    expect(await scanDiscussionAttachment(Buffer.alloc(0), '/unused.sock')).toBe('unavailable');
    const directory = await mkdtemp(join(tmpdir(), 'tf-scan-missing-'));
    try {
      expect(await scanDiscussionAttachment(Buffer.from('abc'), join(directory, 'missing.sock'), 500)).toBe('unavailable');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
