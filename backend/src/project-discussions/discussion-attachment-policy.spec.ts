import { describe, expect, it } from 'vitest';
import { ATTACHMENT_MAX_BYTES, createAttachmentIdentity, validAttachmentIds, validateAttachmentMetadata } from './discussion-attachment-policy.js';

describe('discussion attachment metadata policy', () => {
  it.each([
    ['photo.JPG', 'image/jpeg'], ['photo.png', 'image/png'], ['photo.webp', 'image/webp'],
    ['report.pdf', 'application/pdf'], ['notes.txt', 'text/plain'],
    ['document.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ])('allows declared metadata for %s', (name, mime) => {
    expect(validateAttachmentMetadata(name, mime, ATTACHMENT_MAX_BYTES)).toEqual({ fileName: name, contentType: mime, sizeBytes: ATTACHMENT_MAX_BYTES });
  });
  it.each(['../report.pdf', 'folder/report.pdf', 'folder\\report.pdf', 'bad.exe', '.pdf', 'file.pdf ', 'bad\n.pdf', 'bad\u202e.pdf', 'bad.svg', 'bad.html', 'a'.repeat(241) + '.pdf'])('rejects unsafe name %s', name => {
    expect(validateAttachmentMetadata(name, 'application/pdf', 1)).toBeNull();
  });
  it.each([0, -1, 1.5, NaN, Infinity, ATTACHMENT_MAX_BYTES + 1, '1'])('rejects invalid size %s', size => {
    expect(validateAttachmentMetadata('report.pdf', 'application/pdf', size)).toBeNull();
  });
  it('rejects MIME mismatch and legacy or macro-enabled Office types', () => {
    expect(validateAttachmentMetadata('image.png', 'image/jpeg', 1)).toBeNull();
    expect(validateAttachmentMetadata('report.docm', 'application/vnd.ms-word.document.macroEnabled.12', 1)).toBeNull();
    expect(validateAttachmentMetadata('report.doc', 'application/msword', 1)).toBeNull();
  });
  it('normalizes Unicode filenames and limits UTF-8 bytes', () => {
    expect(validateAttachmentMetadata('Cafe\u0301.pdf', 'application/pdf', 1)?.fileName).toBe('Café.pdf');
    expect(validateAttachmentMetadata('界'.repeat(80) + '.pdf', 'application/pdf', 1)).toBeNull();
  });
  it('creates unique opaque keys and bounds attachment IDs', () => {
    const values = Array.from({ length: 6 }, () => createAttachmentIdentity());
    expect(new Set(values.map(value => value.id)).size).toBe(6);
    expect(values.every(value => value.objectKey === `discussion-attachments/${value.id}`)).toBe(true);
    expect(validAttachmentIds([])).toBe(true);
    expect(validAttachmentIds(values.slice(0, 5).map(value => value.id))).toBe(true);
    expect(validAttachmentIds(values.map(value => value.id))).toBe(false);
    expect(validAttachmentIds([values[0]!.id, values[0]!.id])).toBe(false);
    expect(validAttachmentIds(['not-an-id'])).toBe(false);
    expect(validAttachmentIds(null)).toBe(false);
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(validAttachmentIds(sparse)).toBe(false);
  });
});
