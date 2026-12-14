import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import {
  AVATAR_UPLOAD_MAX_BYTES,
  AVATAR_STORED_MAX_BYTES,
  processAvatar,
} from './avatar-image.js';

async function fixture(format: 'jpeg' | 'png' | 'webp') {
  return sharp({
    create: {
      width: 640,
      height: 480,
      channels: 3,
      background: '#5367a4',
    },
  }).toFormat(format).toBuffer();
}

describe('secure avatar image processing', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    'converts %s into a bounded square WebP avatar',
    async format => {
      const input = await fixture(format);

      const result = await processAvatar(
        input,
        `image/${format}`,
      );

      const metadata = await sharp(result).metadata();

      expect(metadata.format).toBe('webp');
      expect(metadata.width).toBe(256);
      expect(metadata.height).toBe(256);
      expect(result.length).toBeGreaterThan(0);
      expect(result.length)
        .toBeLessThanOrEqual(AVATAR_STORED_MAX_BYTES);
    },
  );

  it('removes original image metadata', async () => {
    const input = await sharp({
      create: {
        width: 320,
        height: 240,
        channels: 3,
        background: '#445566',
      },
    }).withMetadata({ orientation: 6 }).jpeg().toBuffer();

    expect((await sharp(input).metadata()).exif).toBeDefined();

    const output = await processAvatar(input, 'image/jpeg');
    const metadata = await sharp(output).metadata();

    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
  });

  it('rejects a spoofed content type', async () => {
    const input = await fixture('png');

    await expect(processAvatar(input, 'image/jpeg'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects SVG payloads', async () => {
    const input = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );

    await expect(processAvatar(input, 'image/svg+xml'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects arbitrary non-image bytes', async () => {
    await expect(processAvatar(
      Buffer.from('not an image'),
      'image/png',
    )).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a corrupted image', async () => {
    const input = await fixture('png');

    await expect(processAvatar(
      input.subarray(0, 12),
      'image/png',
    )).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['not a buffer', [255, 216, 255], { length: 3 }, new Uint8Array([255, 216, 255]), null].map(input => ({ input })))('rejects non-Buffer image payloads', async ({ input }) => {
    await expect(processAvatar(input, 'image/jpeg')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects non-string content types', async () => {
    await expect(processAvatar(await fixture('png'), ['image/png'])).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects empty uploads', async () => {
    await expect(processAvatar(
      Buffer.alloc(0),
      'image/jpeg',
    )).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects oversized uploads before image decoding', async () => {
    await expect(processAvatar(
      Buffer.alloc(AVATAR_UPLOAD_MAX_BYTES + 1),
      'image/png',
    )).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects images above the decoded pixel limit', async () => {
    const input = await sharp({
      create: {
        width: 4001,
        height: 4000,
        channels: 3,
        background: '#ffffff',
      },
    }).png().toBuffer();

    await expect(processAvatar(input, 'image/png'))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});
