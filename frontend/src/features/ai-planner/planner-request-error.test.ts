import { describe, expect, it } from 'vitest'
import { CombinedGraphQLErrors } from '@apollo/client/errors'
import { classifyPlanningError } from './planner-request-error'

function serverError(message: string) {
  return new CombinedGraphQLErrors({
    errors: [{ message }],
  })
}

describe('AI planning request error classification', () => {
  it('recognizes confirmed user quota rejection', () => {
    expect(classifyPlanningError(serverError(
      'AI planner user daily limit reached',
    ))).toEqual({
      definitiveRejection: true,
      message:
        'Daily AI request limit reached. Your existing plan is safe.',
    })
  })

  it.each([
    'AI planner organization daily limit reached',
    'AI planner global daily limit reached',
    'Organization already has an active AI planning job',
    'Planning draft version changed; refresh and try again',
    'Approved planning drafts cannot be changed',
  ])('recognizes confirmed rejection: %s', (message) => {
    expect(classifyPlanningError(
      serverError(message),
    ).definitiveRejection).toBe(true)
  })

  it('preserves request identity on network failure', () => {
    expect(classifyPlanningError(
      new Error('Network timeout'),
    ).definitiveRejection).toBe(false)
  })

  it('does not trust arbitrary local errors', () => {
    expect(classifyPlanningError(
      new Error('AI planner user daily limit reached'),
    ).definitiveRejection).toBe(false)
  })

  it('does not expose internal server details', () => {
    const failure = classifyPlanningError(
      serverError('Internal database connection details'),
    )

    expect(failure.definitiveRejection).toBe(false)
    expect(failure.message).not.toContain('database connection')
  })

  it('preserves request identity when multiple errors occur', () => {
    const failure = classifyPlanningError(
      new CombinedGraphQLErrors({
        errors: [
          { message: 'AI planner user daily limit reached' },
          { message: 'Unknown execution failure' },
        ],
      }),
    )

    expect(failure.definitiveRejection).toBe(false)
  })
})
