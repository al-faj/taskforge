import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';
import { ATTACHMENT_MAX_BYTES } from './discussion-attachment-policy.js';

export type AttachmentScanResult = 'clean' | 'infected' | 'unavailable';
const MAX_REPLY_BYTES = 4096;
const CHUNK_BYTES = 64 * 1024;

/** clamd INSTREAM on a trusted local Unix socket. No filename, key or content in logs. */
export function scanDiscussionAttachment(
  bytes: Buffer, socketPath: string, timeoutMs = 20_000,
): Promise<AttachmentScanResult> {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > ATTACHMENT_MAX_BYTES ||
      !isAbsolute(socketPath) || socketPath.includes('\0') ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    return Promise.resolve('unavailable');
  }
  const frames: Buffer[] = [Buffer.from('zINSTREAM\0')];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + CHUNK_BYTES);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(chunk.length);
    frames.push(size, chunk);
  }
  frames.push(Buffer.alloc(4));
  const payload = Buffer.concat(frames);
  return new Promise(resolve => {
    const socket = createConnection({ path: socketPath });
    let settled = false;
    let reply = Buffer.alloc(0);
    const finish = (result: AttachmentScanResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish('unavailable'), timeoutMs);
    socket.on('error', () => finish('unavailable'));
    socket.on('end', () => finish('unavailable'));
    socket.on('close', () => finish('unavailable'));
    socket.once('connect', () => { socket.write(payload); });
    socket.on('data', (data: Buffer) => {
      if (reply.length + data.length > MAX_REPLY_BYTES) {
        finish('unavailable');
        return;
      }
      reply = Buffer.concat([reply, data]);
      const terminator = reply.indexOf(0);
      if (terminator < 0) return;
      if (terminator !== reply.length - 1) {
        finish('unavailable');
        return;
      }
      const response = reply.subarray(0, terminator).toString('utf8');
      if (response === 'stream: OK') finish('clean');
      else if (/^stream: [^\r\n]+ FOUND$/u.test(response)) finish('infected');
      else finish('unavailable');
    });
  });
}
