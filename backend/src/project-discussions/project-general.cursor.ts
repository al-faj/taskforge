import { BadRequestException } from '@nestjs/common';

export type GeneralCursor = { createdAt: string; id: string };

export function encodeGeneralCursor(value: GeneralCursor): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeGeneralCursor(value: string): GeneralCursor {
  try {
    if (!value || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error('Invalid cursor');
    }
    const raw = Buffer.from(value, 'base64url');
    if (raw.toString('base64url') !== value) throw new Error('Invalid cursor');
    const object: unknown = JSON.parse(raw.toString('utf8'));
    if (!object || typeof object !== 'object' || Array.isArray(object) ||
        Object.keys(object).sort().join(',') !== 'createdAt,id') {
      throw new Error('Invalid cursor');
    }
    const parsed = object as Record<string, unknown>;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id) ||
        !/^\d{4}-\d\d-\d\dT/.test(parsed.createdAt) ||
        !Number.isFinite(Date.parse(parsed.createdAt))) {
      throw new Error('Invalid cursor');
    }
    const date = new Date(parsed.createdAt);
    if (date.toISOString() !== parsed.createdAt) throw new Error('Invalid cursor');
    return { createdAt: date.toISOString(), id: parsed.id };
  } catch {
    throw new BadRequestException('Invalid discussion cursor');
  }
}
