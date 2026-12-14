import { describe, expect, it } from 'vitest'
import { avatarCrop } from './avatar-crop'
import { validateAvatarFile } from './avatar-api'

describe('avatar crop geometry', () => {
  it('centers a landscape image', () => {
    expect(avatarCrop(800, 400, 1, 50, 50))
      .toEqual({ x: 200, y: 0, side: 400 })
  })

  it('centers a portrait image', () => {
    expect(avatarCrop(400, 800, 1, 50, 50))
      .toEqual({ x: 0, y: 200, side: 400 })
  })

  it('supports zoom', () => {
    expect(avatarCrop(400, 400, 2, 50, 50))
      .toEqual({ x: 100, y: 100, side: 200 })
  })

  it('supports repositioning', () => {
    expect(avatarCrop(800, 400, 2, 100, 100))
      .toEqual({ x: 600, y: 200, side: 200 })
  })
})

describe('avatar file validation', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp'])(
    'accepts %s',
    type => {
      expect(validateAvatarFile(new Blob(['test'], { type })))
        .toBeNull()
    },
  )

  it('rejects SVG files', () => {
    expect(validateAvatarFile(
      new Blob(['<svg/>'], { type: 'image/svg+xml' }),
    )).not.toBeNull()
  })

  it('rejects oversized files', () => {
    expect(validateAvatarFile(
      new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], {
        type: 'image/png',
      }),
    )).not.toBeNull()
  })

  it('rejects empty images', () => {
    expect(validateAvatarFile(
      new Blob([], { type: 'image/png' }),
    )).not.toBeNull()
  })
})
