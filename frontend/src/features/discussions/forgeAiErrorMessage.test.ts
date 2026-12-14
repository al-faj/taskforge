import { describe, expect, it } from 'vitest'
import { forgeAiErrorMessage } from './forgeAiErrorMessage'

describe('Forge AI safe error messages', () => {
  it('explains internal usage limits without exposing technical details', () => {
    const text = forgeAiErrorMessage(new Error('AI assistant usage limit reached'))
    expect(text).toContain('usage limit reached')
    expect(text).toContain('05:30 IST')
  })
  it('explains consent errors', () => {
    expect(forgeAiErrorMessage(new Error('AI assistant project consent required'))).toContain('project consent')
  })
  it('explains request throttling', () => {
    expect(forgeAiErrorMessage(new Error('Too Many Requests'))).toContain('after a minute')
  })
  it('explains provider downtime', () => {
    expect(forgeAiErrorMessage(new Error('AI assistant temporarily unavailable'))).toContain('temporarily unavailable')
  })
  it('does not leak an unknown raw server message', () => {
    expect(forgeAiErrorMessage(new Error('provider secret detail'))).not.toContain('secret')
  })
  it('handles non-error values safely', () => {
    expect(forgeAiErrorMessage({ message: 'private internal information' })).not.toContain('private')
  })
})
