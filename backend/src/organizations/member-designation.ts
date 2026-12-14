import { BadRequestException } from '@nestjs/common';
import {
  containsUnsupportedControlCharacters,
  unicodeCodePointLength,
} from '../common/validation/input-validation.js';

export function normalizeDesignation(value: unknown): string | null {
  if (value === null) return null;

  if (
    typeof value !== 'string' ||
    unicodeCodePointLength(value) > 100 ||
    containsUnsupportedControlCharacters(value)
  ) {
    throw new BadRequestException('Invalid member designation');
  }

  return value.trim() || null;
}
