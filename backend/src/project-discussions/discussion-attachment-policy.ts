import { randomUUID } from 'node:crypto';

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_PER_MESSAGE = 5;
export const ATTACHMENT_STAGE_TTL_MS = 60 * 60 * 1000;
export const ATTACHMENT_MAX_NAME_BYTES = 240;

const MIME_BY_EXTENSION = new Map<string, string>([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['webp', 'image/webp'], ['pdf', 'application/pdf'], ['txt', 'text/plain'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
]);

export type AttachmentMetadata = Readonly<{
  fileName: string;
  contentType: string;
  sizeBytes: number;
}>;

/** Metadata preflight only. Actual bytes must pass content inspection and malware policy before READY. */
export function validateAttachmentMetadata(
  fileName: unknown, contentType: unknown, sizeBytes: unknown,
): AttachmentMetadata | null {
  if (typeof fileName !== 'string' || typeof contentType !== 'string' ||
      typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 1 || sizeBytes > ATTACHMENT_MAX_BYTES) return null;
  const name = fileName.normalize('NFC');
  if (!name || name !== name.trim() || Buffer.byteLength(name, 'utf8') > ATTACHMENT_MAX_NAME_BYTES ||
      name.startsWith('.') || /[\\/:*?"<>|]/u.test(name) ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name)) return null;
  const dot = name.lastIndexOf('.');
  if (dot < 1) return null;
  const expected = MIME_BY_EXTENSION.get(name.slice(dot + 1).toLowerCase());
  if (!expected || expected !== contentType) return null;
  return { fileName: name, contentType: expected, sizeBytes };
}

/** Object keys are always server-generated, never derived from an uploaded filename. */
export function createAttachmentIdentity(): { id: string; objectKey: string } {
  const id = randomUUID();
  return { id, objectKey: `discussion-attachments/${id}` };
}

/** No duplicate IDs; no cross-message or cross-tenant permissions implied by this validation. */
export function validAttachmentIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= ATTACHMENT_MAX_PER_MESSAGE &&
    Array.from(value).every(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)) &&
    new Set(value).size === value.length;
}
