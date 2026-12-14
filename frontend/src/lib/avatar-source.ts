import { validateAvatarSource } from './avatar-api'

export const MAX_SOURCE_PIXELS = 50_000_000
export const MAX_SOURCE_EDGE = 12_000
export const MAX_WORKING_EDGE = 2048

type Dimensions = {
  width: number
  height: number
}

function invalidImage(): never {
  throw new Error('Invalid or unsupported image file.')
}

function validateDimensions(
  width: number,
  height: number,
): Dimensions {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return invalidImage()
  }

  if (
    width > MAX_SOURCE_EDGE ||
    height > MAX_SOURCE_EDGE ||
    width * height > MAX_SOURCE_PIXELS
  ) {
    throw new Error(
      'Choose an image up to 50 megapixels and 12000 pixels per side.',
    )
  }

  return { width, height }
}

export function readAvatarDimensions(
  bytes: Uint8Array,
  mime: string,
): Dimensions {
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  )

  const textAt = (offset: number, value: string) =>
    Array.from(value).every(
      (char, index) =>
        bytes[offset + index] === char.charCodeAt(0),
    )

  // PNG: inspect the IHDR dimensions before decoding.
  if (mime === 'image/png') {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10]

    if (
      bytes.length < 33 ||
      !signature.every((value, index) => bytes[index] === value) ||
      view.getUint32(8) !== 13 ||
      !textAt(12, 'IHDR')
    ) {
      return invalidImage()
    }

    return validateDimensions(
      view.getUint32(16),
      view.getUint32(20),
    )
  }

  // JPEG: inspect the Start of Frame segment.
  if (mime === 'image/jpeg') {
    if (
      bytes.length < 4 ||
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8
    ) {
      return invalidImage()
    }

    const frameMarkers = new Set([
      0xc0, 0xc1, 0xc2, 0xc3,
      0xc5, 0xc6, 0xc7,
      0xc9, 0xca, 0xcb,
      0xcd, 0xce, 0xcf,
    ])

    let offset = 2

    while (offset < bytes.length) {
      if (bytes[offset++] !== 0xff) return invalidImage()

      while (
        offset < bytes.length &&
        bytes[offset] === 0xff
      ) offset++

      if (offset >= bytes.length) return invalidImage()

      const marker = bytes[offset++]

      if (marker === 0xda || marker === 0xd9) break

      if (
        marker === 0x00 ||
        marker === 0xd8 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        return invalidImage()
      }

      if (offset + 2 > bytes.length) return invalidImage()

      const length = view.getUint16(offset)

      if (
        length < 2 ||
        offset + length > bytes.length
      ) {
        return invalidImage()
      }

      if (frameMarkers.has(marker)) {
        if (length < 8) return invalidImage()

        return validateDimensions(
          view.getUint16(offset + 5),
          view.getUint16(offset + 3),
        )
      }

      offset += length
    }

    return invalidImage()
  }

  // WebP: inspect the first supported image header.
  if (mime === 'image/webp') {
    if (
      bytes.length < 20 ||
      !textAt(0, 'RIFF') ||
      !textAt(8, 'WEBP')
    ) {
      return invalidImage()
    }

    const riffEnd = view.getUint32(4, true) + 8
    const chunkSize = view.getUint32(16, true)

    if (
      riffEnd !== bytes.length ||
      20 + chunkSize > riffEnd
    ) {
      return invalidImage()
    }

    // Extended WebP.
    if (textAt(12, 'VP8X')) {
      if (chunkSize !== 10) return invalidImage()

      if ((bytes[20] & 0x02) !== 0) {
        throw new Error('Choose a non-animated profile photo.')
      }

      const width = 1 + (
        bytes[24] |
        (bytes[25] << 8) |
        (bytes[26] << 16)
      )

      const height = 1 + (
        bytes[27] |
        (bytes[28] << 8) |
        (bytes[29] << 16)
      )

      return validateDimensions(width, height)
    }

    // Lossy WebP.
    if (textAt(12, 'VP8 ')) {
      if (
        chunkSize < 10 ||
        (bytes[20] & 1) !== 0 ||
        bytes[23] !== 0x9d ||
        bytes[24] !== 0x01 ||
        bytes[25] !== 0x2a
      ) {
        return invalidImage()
      }

      return validateDimensions(
        view.getUint16(26, true) & 0x3fff,
        view.getUint16(28, true) & 0x3fff,
      )
    }

    // Lossless WebP.
    if (textAt(12, 'VP8L')) {
      if (chunkSize < 5 || bytes[20] !== 0x2f) {
        return invalidImage()
      }

      const bits = view.getUint32(21, true)

      return validateDimensions(
        1 + (bits & 0x3fff),
        1 + ((bits >>> 14) & 0x3fff),
      )
    }
  }

  return invalidImage()
}

export async function prepareAvatarSource(
  file: File,
): Promise<ImageBitmap> {
  const error = validateAvatarSource(file)

  if (error) throw new Error(error)

  const dimensions = readAvatarDimensions(
    new Uint8Array(await file.arrayBuffer()),
    file.type,
  )

  const largest = Math.max(
    dimensions.width,
    dimensions.height,
  )

  const options: ImageBitmapOptions = {
    imageOrientation: 'from-image',
    resizeQuality: 'high',
  }

  if (largest > MAX_WORKING_EDGE) {
    if (dimensions.width >= dimensions.height) {
      options.resizeWidth = MAX_WORKING_EDGE
    } else {
      options.resizeHeight = MAX_WORKING_EDGE
    }
  }

  const bitmap = await createImageBitmap(file, options)

  try {
    validateDimensions(bitmap.width, bitmap.height)

    const decodedEdge = Math.max(bitmap.width, bitmap.height)

    // Correct dimensions when image orientation affects resizing.
    if (decodedEdge > MAX_WORKING_EDGE) {
      const scale = MAX_WORKING_EDGE / decodedEdge

      return await createImageBitmap(bitmap, {
        resizeWidth: Math.max(1, Math.round(bitmap.width * scale)),
        resizeHeight: Math.max(1, Math.round(bitmap.height * scale)),
        resizeQuality: 'high',
      })
    }

    return bitmap
  } catch (error) {
    bitmap.close()
    throw error
  } finally {
    if (
      Math.max(bitmap.width, bitmap.height) > MAX_WORKING_EDGE
    ) {
      bitmap.close()
    }
  }
}
