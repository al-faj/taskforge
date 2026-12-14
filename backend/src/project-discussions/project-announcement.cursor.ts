import { BadRequestException } from '@nestjs/common';

interface AnnouncementCursor {
  pinned: boolean;
  createdAt: string;
  id: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeAnnouncementCursor(cursor: AnnouncementCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeAnnouncementCursor(value: string): AnnouncementCursor {
  try {
    if (!value || value.length > 512) throw new Error('invalid');
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<AnnouncementCursor>;
    const date = new Date(parsed.createdAt ?? '');
    if (
      typeof parsed.pinned !== 'boolean' ||
      typeof parsed.createdAt !== 'string' ||
      Number.isNaN(date.getTime()) ||
      typeof parsed.id !== 'string' ||
      !UUID_PATTERN.test(parsed.id)
    ) throw new Error('invalid');
    return { pinned: parsed.pinned, createdAt: date.toISOString(), id: parsed.id };
  } catch {
    throw new BadRequestException('Invalid announcement cursor');
  }
}
