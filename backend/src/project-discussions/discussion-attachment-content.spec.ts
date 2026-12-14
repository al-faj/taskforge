import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { validateDiscussionAttachmentContent as validate } from './discussion-attachment-content.js';

describe('attachment content preflight', () => {
  it('allows UTF-8 text but rejects binary, empty and invalid UTF-8 data', async () => {
    expect(await validate('notes.txt', 'text/plain', Buffer.from('Meeting notes\nहिन्दी\t2026'))).toBe(true);
    for (const bytes of [Buffer.from([0xff]), Buffer.from('a\0b'), Buffer.from('   '), Buffer.alloc(0)]) {
      expect(await validate('notes.txt', 'text/plain', bytes)).toBe(false);
    }
  });
  it('checks PDF header and ending, without claiming full PDF validation', async () => {
    expect(await validate('report.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n%%EOF\n'))).toBe(true);
    expect(await validate('report.pdf', 'application/pdf', Buffer.from('not a pdf\n%%EOF'))).toBe(false);
    expect(await validate('report.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n%%EOF\nextra'))).toBe(false);
  });
  it.each(['png', 'jpeg', 'webp'] as const)('decodes %s and rejects format mismatch or truncation', async format => {
    const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#444444' } }).toFormat(format).toBuffer();
    expect(await validate(`picture.${format}`, `image/${format}`, bytes)).toBe(true);
    expect(await validate(`picture.${format}`, `image/${format}`, bytes.subarray(0, 12))).toBe(false);
    expect(await validate('picture.pdf', 'application/pdf', bytes)).toBe(false);
  });
  it('fails closed on office archives until archive inspection is implemented', async () => {
    expect(await validate('report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('PK\x03\x04'))).toBe(false);
  });
});
