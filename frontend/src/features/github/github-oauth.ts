const STORAGE_KEY = 'taskforge.github.connection'
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/
const ID_PATTERN = /^[1-9]\d{0,19}$/
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GITHUB_CALLBACK_PATH = '/github/callback'

export interface ConnectionAttempt {
  userId: string
  organizationId: string
  state: string
  expiresAt: number
  installationId?: string
}

export function validateGitHubUrl(
  value: string,
  stage: 'install' | 'authorize',
): URL {
  const url = new URL(value)

  if (
    url.origin !== 'https://github.com' ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.getAll('state').length !== 1 ||
    !STATE_PATTERN.test(url.searchParams.get('state') ?? '')
  ) {
    throw new Error('Invalid GitHub redirect')
  }

  if (
    stage === 'install'
      ? !/^\/apps\/[A-Za-z0-9-]+\/installations\/new$/.test(url.pathname)
      : url.pathname !== '/login/oauth/authorize'
  ) {
    throw new Error('Invalid GitHub redirect')
  }

  return url
}

export function saveAttempt(attempt: ConnectionAttempt) {
  if (
    !UUID_PATTERN.test(attempt.organizationId) ||
    !STATE_PATTERN.test(attempt.state) ||
    !Number.isFinite(attempt.expiresAt) ||
    attempt.expiresAt <= Date.now() ||
    (
      attempt.installationId !== undefined &&
      !ID_PATTERN.test(attempt.installationId)
    )
  ) {
    throw new Error('Invalid connection attempt')
  }

  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(attempt))
}

export function clearAttempt() {
  sessionStorage.removeItem(STORAGE_KEY)
}

export function readAttempt(
  userId: string,
  state: string,
): ConnectionAttempt {
  const raw = sessionStorage.getItem(STORAGE_KEY)

  if (!raw) throw new Error('Missing connection attempt')

  const attempt = JSON.parse(raw) as ConnectionAttempt

  if (
    attempt.userId !== userId ||
    attempt.state !== state ||
    !STATE_PATTERN.test(state) ||
    !UUID_PATTERN.test(attempt.organizationId) ||
    !Number.isFinite(attempt.expiresAt) ||
    attempt.expiresAt <= Date.now() ||
    (
      attempt.installationId !== undefined &&
      !ID_PATTERN.test(attempt.installationId)
    )
  ) {
    throw new Error('Invalid connection attempt')
  }

  return attempt
}

export function parseGitHubCallback(search: string) {
  const params = new URLSearchParams(search)

  if (params.has('error')) {
    throw new Error('GitHub authorization declined')
  }

  for (const key of ['state', 'code', 'installation_id']) {
    if (params.getAll(key).length > 1) {
      throw new Error('Invalid callback parameters')
    }
  }

  const state = params.get('state') ?? ''
  const installationId = params.get('installation_id')
  const code = params.get('code')

  if (!STATE_PATTERN.test(state)) {
    throw new Error('Invalid callback state')
  }

  if (
    (installationId === null) === (code === null) ||
    (installationId !== null && !ID_PATTERN.test(installationId)) ||
    (code !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(code))
  ) {
    throw new Error('Invalid callback')
  }

  return { state, installationId, code }
}
