import { describe, expect, it, vi } from 'vitest'
import {
  validateAvatarFile,
  validateAvatarSource,
} from './avatar-api'
import {
  AVATAR_COMPRESSION_TARGET,
  compressAvatar,
} from './avatar-compression'

function image(size: number, type = 'image/webp') {
  return new Blob([new Uint8Array(size)], { type })
}

function canvasWith(outputs: Array<Blob | null>) {
  let index = 0

  const toBlob = vi.fn(
    (callback: BlobCallback) => {
      callback(outputs[Math.min(index++, outputs.length - 1)])
    },
  )

  const canvas = {
    width: 256,
    height: 256,
    toBlob,
  } as unknown as HTMLCanvasElement

  return { canvas, toBlob }
}

describe('avatar source selection limits', () => {
  it('accepts a 5 MB original image', () => {
    expect(validateAvatarSource(
      image(5 * 1024 * 1024, 'image/jpeg'),
    )).toBeNull()
  })

  it('accepts an original image exactly 25 MB', () => {
    expect(validateAvatarSource(
      image(25 * 1024 * 1024, 'image/png'),
    )).toBeNull()
  })

  it('rejects an original image larger than 25 MB', () => {
    expect(validateAvatarSource(
      image(25 * 1024 * 1024 + 1),
    )).not.toBeNull()
  })

  it('continues to reject SVG images', () => {
    expect(validateAvatarSource(
      image(100, 'image/svg+xml'),
    )).not.toBeNull()
  })

  it('continues to reject empty images', () => {
    expect(validateAvatarSource(image(0))).not.toBeNull()
  })

  it('preserves the existing 2 MB upload limit', () => {
    const original = image(5 * 1024 * 1024)

    expect(validateAvatarSource(original)).toBeNull()
    expect(validateAvatarFile(original)).not.toBeNull()
  })
})

describe('automatic avatar compression', () => {
  it('accepts the first compressed image within the target', async () => {
    const blob = image(48 * 1024)
    const { canvas, toBlob } = canvasWith([blob])

    expect(await compressAvatar(canvas)).toBe(blob)
    expect(toBlob).toHaveBeenCalledTimes(1)
  })

  it('automatically retries with reduced quality', async () => {
    const blob = image(72 * 1024)

    const { canvas, toBlob } = canvasWith([
      image(140 * 1024),
      image(110 * 1024),
      blob,
    ])

    expect(await compressAvatar(canvas)).toBe(blob)
    expect(toBlob).toHaveBeenCalledTimes(3)

    expect(toBlob.mock.calls).toHaveLength(3)
  })

  it('accepts an image exactly at the target size', async () => {
    const blob = image(AVATAR_COMPRESSION_TARGET)
    const { canvas } = canvasWith([blob])

    expect(await compressAvatar(canvas)).toBe(blob)
  })

  it('rejects failed image encoding', async () => {
    const { canvas } = canvasWith([null])

    await expect(compressAvatar(canvas)).rejects.toThrow()
  })

  it('rejects an unexpected encoded image format', async () => {
    const { canvas } = canvasWith([
      image(1000, 'image/png'),
    ])

    await expect(compressAvatar(canvas)).rejects.toThrow()
  })

  it('bounds the number of compression attempts', async () => {
    const { canvas, toBlob } = canvasWith([
      image(AVATAR_COMPRESSION_TARGET + 1),
    ])

    await expect(compressAvatar(canvas)).rejects.toThrow()

    expect(toBlob).toHaveBeenCalledTimes(5)
  })

  it('rejects unexpected canvas dimensions', async () => {
    const { canvas } = canvasWith([image(1000)])

    canvas.width = 512

    await expect(compressAvatar(canvas)).rejects.toThrow()
  })
})
