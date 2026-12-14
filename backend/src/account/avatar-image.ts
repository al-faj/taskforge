import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export const AVATAR_UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_STORED_MAX_BYTES = 128 * 1024;
export const AVATAR_DIMENSION = 256;

const MAX_PIXELS = 16_000_000;

type SupportedFormat = 'jpeg' | 'png' | 'webp';

function detectFormat(input: Buffer): SupportedFormat | null {
  if (
    input.byteLength >= 3 &&
    input[0] === 0xff &&
    input[1] === 0xd8 &&
    input[2] === 0xff
  ) {
    return 'jpeg';
  }

  if (
    input.byteLength >= 8 &&
    input.subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    )
  ) {
    return 'png';
  }

  if (
    input.byteLength >= 12 &&
    input.subarray(0, 4).toString('ascii') === 'RIFF' &&
    input.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

export async function processAvatar(
  input: unknown,
  contentType: unknown,
): Promise<Buffer> {
  try {
    if (
      typeof input === 'string' || Array.isArray(input) || !Buffer.isBuffer(input) ||
      input.byteLength === 0 ||
      input.byteLength > AVATAR_UPLOAD_MAX_BYTES
    ) {
      throw new Error('Invalid image size');
    }

    const format = detectFormat(input);

    if (!format || typeof contentType !== 'string' || contentType !== `image/${format}`) {
      throw new Error('Invalid image format');
    }

    const image = sharp(input, {
      limitInputPixels: MAX_PIXELS,
      failOn: 'warning',
      sequentialRead: true,
      animated: false,
    });

    const metadata = await image.metadata();

    if (
      metadata.format !== format ||
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > MAX_PIXELS ||
      (metadata.pages ?? 1) !== 1
    ) {
      throw new Error('Invalid image metadata');
    }

    const output = await image
      .rotate()
      .resize(AVATAR_DIMENSION, AVATAR_DIMENSION, {
        fit: 'cover',
        position: 'centre',
      })
      .webp({
        quality: 82,
        effort: 4,
      })
      .toBuffer();

    if (
      output.length === 0 ||
      output.length > AVATAR_STORED_MAX_BYTES
    ) {
      throw new Error('Invalid processed image size');
    }

    return output;
  } catch {
    throw new BadRequestException('Invalid profile photo');
  }
}
