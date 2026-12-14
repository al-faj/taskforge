import { getAccessToken, getSessionVersion } from './auth-tokens'
import { refreshSession } from './session-refresh'

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024
export const MAX_AVATAR_SOURCE_BYTES = 25 * 1024 * 1024

export const AVATAR_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function endpoint() {
  const graphql = new URL(
    import.meta.env.VITE_GRAPHQL_URL || 'http://localhost:3000/graphql',
    window.location.origin,
  )

  graphql.pathname = graphql.pathname.replace(/\/graphql\/?$/, '') + '/account/avatar'
  graphql.search = ''
  graphql.hash = ''

  return graphql.toString()
}

function assertSession(version: number) {
  if (version !== getSessionVersion()) {
    throw new Error('Your session has changed.')
  }
}

function errorMessage(status: number) {
  switch (status) {
    case 400: return 'Invalid or unsupported profile photo.'
    case 401: return 'Your session has expired. Sign in again.'
    case 413: return 'The image exceeds the upload limit.'
    case 415: return 'Choose a JPEG, PNG or WebP image.'
    case 429: return 'Too many requests. Please try again later.'
    default: return 'Unable to complete the photo request.'
  }
}

async function send(
  url: string,
  version: number,
  options: RequestInit,
) {
  assertSession(version)

  const token = getAccessToken()

  if (!token) {
    throw new Error('Authentication required.')
  }

  const response = await fetch(url, {
    ...options,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...options.headers,
      Authorization: 'Bearer ' + token,
    },
  })

  assertSession(version)

  return response
}

export function validateAvatarSource(file: Blob): string | null {
  if (!AVATAR_TYPES.some(type => type === file.type)) {
    return 'Choose a JPEG, PNG or WebP image.'
  }

  if (file.size === 0 || file.size > MAX_AVATAR_SOURCE_BYTES) {
    return 'Choose a non-empty image up to 25 MB.'
  }

  return null
}

export function validateAvatarFile(file: Blob): string | null {
  if (!AVATAR_TYPES.some(type => type === file.type)) {
    return 'Choose a JPEG, PNG or WebP image.'
  }

  if (file.size === 0 || file.size > MAX_AVATAR_BYTES) {
    return 'Choose an image smaller than or equal to 2 MB.'
  }

  return null
}

export async function readAvatar(
  userId: string,
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (!UUID.test(userId)) return null

  const version = getSessionVersion()
  const url = endpoint() + '/' + encodeURIComponent(userId)

  let response = await send(url, version, {
    method: 'GET',
    signal,
  })

  // Only read operations may be retried after refreshing authentication.
  if (response.status === 401 && !signal?.aborted) {
    const outcome = await refreshSession(version)

    assertSession(version)

    if (outcome === 'success' && !signal?.aborted) {
      response = await send(url, version, {
        method: 'GET',
        signal,
      })
    }
  }

  if (response.status === 404) return null

  if (!response.ok) {
    throw new Error(errorMessage(response.status))
  }

  if (response.headers.get('content-type') !== 'image/webp') {
    throw new Error('Invalid profile photo response.')
  }

  const blob = await response.blob()

  assertSession(version)

  if (blob.size === 0 || blob.size > 128 * 1024) {
    throw new Error('Invalid profile photo response.')
  }

  return blob
}

export async function uploadAvatar(
  image: Blob,
): Promise<string> {
  const validation = validateAvatarFile(image)

  if (validation) throw new Error(validation)

  const version = getSessionVersion()

  const response = await send(endpoint(), version, {
    method: 'POST',
    headers: {
      'Content-Type': image.type,
    },
    body: image,
  })

  // Never automatically replay a photo mutation.
  if (!response.ok) {
    throw new Error(errorMessage(response.status))
  }

  const result = await response.json() as {
    avatarVersion?: unknown
  }

  assertSession(version)

  if (
    typeof result.avatarVersion !== 'string' ||
    !UUID.test(result.avatarVersion)
  ) {
    throw new Error('Photo update could not be confirmed.')
  }

  return result.avatarVersion
}

export async function removeAvatar(): Promise<void> {
  const version = getSessionVersion()

  const response = await send(endpoint() + '/remove', version, {
    method: 'POST',
  })

  if (!response.ok) {
    throw new Error(errorMessage(response.status))
  }

  const result = await response.json() as {
    avatarVersion?: unknown
  }

  assertSession(version)

  if (result.avatarVersion !== null) {
    throw new Error('Photo removal could not be confirmed.')
  }
}
