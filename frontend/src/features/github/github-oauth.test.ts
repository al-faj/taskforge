import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearAttempt,
  parseGitHubCallback,
  readAttempt,
  saveAttempt,
  validateGitHubUrl,
} from './github-oauth'

const state = 'a'.repeat(43)

const attempt = {
  userId: 'synthetic-user',
  organizationId: '12345678-1234-4234-8234-123456789012',
  state,
  expiresAt: Date.now() + 600_000,
}

beforeEach(() => sessionStorage.clear())

describe('GitHub OAuth browser security', () => {
  it('accepts the approved GitHub installation URL', () => {
    expect(validateGitHubUrl(
      `https://github.com/apps/taskforge/installations/new?state=${state}`,
      'install',
    ).hostname).toBe('github.com')
  })

  it.each([
    'https://github.com.evil.example',
    'http://github.com',
    'https://evil.example',
    'https://user@github.com',
  ])('rejects unsafe redirects: %s', (origin) => {
    expect(() => validateGitHubUrl(
      `${origin}/apps/taskforge/installations/new?state=${state}`,
      'install',
    )).toThrow()
  })

  it('rejects an unexpected GitHub redirect path', () => {
    expect(() => validateGitHubUrl(
      `https://github.com/unexpected?state=${state}`,
      'install',
    )).toThrow()
  })

  it('accepts a valid installation callback', () => {
    expect(parseGitHubCallback(
      `?state=${state}&installation_id=123`,
    ).installationId).toBe('123')
  })

  it('accepts a valid authorization callback', () => {
    expect(parseGitHubCallback(
      `?state=${state}&code=synthetic-code`,
    ).code).toBe('synthetic-code')
  })

  it('rejects duplicate state parameters', () => {
    expect(() => parseGitHubCallback(
      `?state=${state}&state=${state}&code=test`,
    )).toThrow()
  })

  it('rejects mixed callback stages', () => {
    expect(() => parseGitHubCallback(
      `?state=${state}&code=test&installation_id=123`,
    )).toThrow()
  })

  it('rejects provider errors', () => {
    expect(() => parseGitHubCallback(
      `?state=${state}&error=access_denied`,
    )).toThrow()
  })

  it('binds attempts to the initiating account', () => {
    saveAttempt(attempt)

    expect(readAttempt(attempt.userId, state)).toEqual(attempt)

    expect(() => readAttempt('another-user', state)).toThrow()
  })

  it('rejects a different state', () => {
    saveAttempt(attempt)
    expect(() => readAttempt(
      attempt.userId,
      'b'.repeat(43),
    )).toThrow()
  })

  it('rejects expired connection attempts', () => {
    expect(() => saveAttempt({
      ...attempt,
      expiresAt: Date.now() - 1000,
    })).toThrow()
  })

  it('cannot reuse a cleared attempt', () => {
    saveAttempt(attempt)
    clearAttempt()

    expect(() => readAttempt(attempt.userId, state)).toThrow()
  })
})
