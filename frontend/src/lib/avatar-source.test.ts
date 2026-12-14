import { describe, expect, it } from 'vitest'
import { readAvatarDimensions } from './avatar-source'

function png(width: number, height: number) {
  const bytes = new Uint8Array(33)
  const view = new DataView(bytes.buffer)

  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])

  view.setUint32(8, 13)
  bytes.set([73, 72, 68, 82], 12)

  view.setUint32(16, width)
  view.setUint32(20, height)

  return bytes
}

function jpeg(width: number, height: number) {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0,
    0, 11, 8,
    height >>> 8, height & 255,
    width >>> 8, width & 255,
    1, 1, 0x11, 0,
  ])
}

function webp(width: number, height: number) {
  const bytes = new Uint8Array(30)
  const view = new DataView(bytes.buffer)

  bytes.set([82, 73, 70, 70], 0)
  view.setUint32(4, 22, true)
  bytes.set([87, 69, 66, 80], 8)
  bytes.set([86, 80, 56, 88], 12)
  view.setUint32(16, 10, true)

  const w = width - 1
  const h = height - 1

  bytes.set([w & 255, (w >>> 8) & 255, w >>> 16], 24)
  bytes.set([h & 255, (h >>> 8) & 255, h >>> 16], 27)

  return bytes
}

describe('pre-decode avatar dimensions', () => {
  it('accepts the reported 23.14 megapixel JPEG dimensions', () => {
    expect(readAvatarDimensions(
      jpeg(4166, 5555),
      'image/jpeg',
    )).toEqual({
      width: 4166,
      height: 5555,
    })
  })

  it('accepts valid PNG dimensions', () => {
    expect(readAvatarDimensions(
      png(4000, 5000),
      'image/png',
    )).toEqual({
      width: 4000,
      height: 5000,
    })
  })

  it('accepts extended WebP dimensions', () => {
    expect(readAvatarDimensions(
      webp(3000, 4000),
      'image/webp',
    )).toEqual({
      width: 3000,
      height: 4000,
    })
  })

  it('accepts exactly 50 megapixels', () => {
    expect(readAvatarDimensions(
      png(5000, 10000),
      'image/png',
    )).toEqual({
      width: 5000,
      height: 10000,
    })
  })

  it('rejects excessive decoded pixel counts', () => {
    expect(() => readAvatarDimensions(
      png(8000, 8000),
      'image/png',
    )).toThrow()
  })

  it('rejects excessive individual dimensions', () => {
    expect(() => readAvatarDimensions(
      png(12001, 100),
      'image/png',
    )).toThrow()
  })

  it('rejects zero dimensions', () => {
    expect(() => readAvatarDimensions(
      png(0, 100),
      'image/png',
    )).toThrow()
  })

  it('rejects a JPEG disguised as PNG', () => {
    expect(() => readAvatarDimensions(
      jpeg(400, 400),
      'image/png',
    )).toThrow()
  })

  it('rejects a truncated JPEG header', () => {
    expect(() => readAvatarDimensions(
      jpeg(400, 400).subarray(0, 8),
      'image/jpeg',
    )).toThrow()
  })

  it('rejects malformed image headers', () => {
    expect(() => readAvatarDimensions(
      new Uint8Array(40),
      'image/webp',
    )).toThrow()
  })

  it('rejects an animated WebP header', () => {
    const bytes = webp(400, 400)
    bytes[20] = 0x02

    expect(() => readAvatarDimensions(
      bytes,
      'image/webp',
    )).toThrow()
  })
})
