import sharp from 'sharp';
import { ATTACHMENT_MAX_BYTES, validateAttachmentMetadata } from './discussion-attachment-policy.js';

const MAX_PIXELS = 16_000_000;

/** Conservative byte preflight, not a malware scanner or full document parser.
 * Office archives are deliberately blocked until bounded OOXML inspection exists.
 * Original accepted bytes must still be scanned and served as downloads, not executable content.
 */
export async function validateDiscussionAttachmentContent(
  name: string, contentType: string, bytes: Buffer,
): Promise<boolean> {
  if (!Buffer.isBuffer(bytes) || bytes.length > ATTACHMENT_MAX_BYTES ||
      !validateAttachmentMetadata(name, contentType, bytes.length)) return false;
  try {
    if (contentType === 'text/plain') {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return text.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\r\n\t]/gu, ''));
    }
    if (contentType === 'application/pdf') {
      // Reject wrong signatures and unexpected trailing data. This is not a full PDF parser.
      const header = bytes.subarray(0, 9).toString('latin1');
      const tail = bytes.subarray(-1024).toString('latin1');
      return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]$/u.test(header) && /%%EOF[\r\n\t ]*$/u.test(tail);
    }
    if (contentType === 'image/jpeg' || contentType === 'image/png' || contentType === 'image/webp') {
      const expected = contentType.slice(6);
      // Explicit signatures keep unrelated formats out of the decoder.
      if (expected === 'jpeg' && !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217)) return false;
      if (expected === 'png' && (!bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || !bytes.subarray(-12).equals(Buffer.from([0,0,0,0,73,69,78,68,174,66,96,130])))) return false;
      if (expected === 'webp' && (bytes.length < 12 || bytes.subarray(0, 4).toString('latin1') !== 'RIFF' || bytes.subarray(8, 12).toString('latin1') !== 'WEBP' || bytes.readUInt32LE(4) !== bytes.length - 8)) return false;
      const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true, animated: false });
      const metadata = await image.metadata();
      if (metadata.format !== expected || !metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS || (metadata.pages ?? 1) !== 1) return false;
      // Force a bounded decode rather than trusting the dimensions in a header alone.
      await image.stats();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
