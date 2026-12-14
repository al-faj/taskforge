import { validateAvatarFile } from './avatar-api'

export const AVATAR_COMPRESSION_TARGET = 96 * 1024

const QUALITIES = [0.9, 0.82, 0.72, 0.62, 0.5]

function encode(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob || blob.size === 0) {
        reject(new Error('Unable to compress your profile photo.'))
        return
      }

      if (blob.type !== 'image/webp') {
        reject(new Error('WebP encoding is unavailable in this browser.'))
        return
      }

      resolve(blob)
    }, 'image/webp', quality)
  })
}

export async function compressAvatar(
  canvas: HTMLCanvasElement,
): Promise<Blob> {
  if (canvas.width !== 256 || canvas.height !== 256) {
    throw new Error('Invalid profile photo dimensions.')
  }

  for (const quality of QUALITIES) {
    const blob = await encode(canvas, quality)

    if (
      blob.size <= AVATAR_COMPRESSION_TARGET &&
      validateAvatarFile(blob) === null
    ) {
      return blob
    }
  }

  throw new Error(
    'Unable to compress this image. Please choose another photo.',
  )
}
