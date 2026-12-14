import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  requestEmailVerification,
  verifyEmail,
} from './email-verification'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function response(payload: unknown, status = 200) {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  })
}

describe('Email verification API security', () => {
  it('sends verification secrets only in the request body', async () => {
    const token = 'a'.repeat(64)
    const password = 'SyntheticPassword123!'

    response({ data: { verifyEmail: true } })

    expect(await verifyEmail(token, password)).toBe('success')

    const [url, options] = fetchMock.mock.calls[0]

    expect(String(url)).not.toContain(token)
    expect(String(url)).not.toContain(password)

    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })

    expect(JSON.parse(options.body).variables).toEqual({
      input: { token, password },
    })

    expect(options.headers).not.toHaveProperty('Authorization')
    expect(options.headers).not.toHaveProperty('authorization')
  })

  it('returns a generic resend result', async () => {
    response({
      data: { requestEmailVerification: true },
    })

    expect(await requestEmailVerification('user@example.invalid'))
      .toBe('success')
  })

  it('recognizes expired verification links', async () => {
    response({
      errors: [{
        message: 'Invalid or expired email verification token',
      }],
    })

    expect(await verifyEmail('a'.repeat(64), 'password'))
      .toBe('invalid')
  })

  it('recognizes incorrect password responses', async () => {
    response({
      errors: [{
        message: 'Invalid email or password',
      }],
    })

    expect(await verifyEmail('a'.repeat(64), 'password'))
      .toBe('incorrect-password')
  })

  it('handles HTTP rate limiting', async () => {
    response({}, 429)

    expect(await requestEmailVerification('user@example.invalid'))
      .toBe('throttled')
  })

  it('handles GraphQL rate limiting', async () => {
    response({
      errors: [{
        extensions: { code: 'TOO_MANY_REQUESTS' },
      }],
    })

    expect(await requestEmailVerification('user@example.invalid'))
      .toBe('throttled')
  })

  it('never returns unexpected server error messages', async () => {
    response({
      errors: [{
        message: 'Synthetic private database details',
      }],
    })

    expect(await verifyEmail('a'.repeat(64), 'password'))
      .toBe('unavailable')
  })

  it('rejects unsuccessful responses even with a true payload', async () => {
    response({ data: { verifyEmail: true } }, 500)

    expect(await verifyEmail('a'.repeat(64), 'password'))
      .toBe('unavailable')
  })

  it('handles network failures safely', async () => {
    fetchMock.mockRejectedValue(
      new Error('Synthetic private network details'),
    )

    expect(await requestEmailVerification('user@example.invalid'))
      .toBe('unavailable')
  })
})
