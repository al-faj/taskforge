import { describe, expect, it } from 'vitest'
import { summarizeUsage } from './planner-usage'
import type { AiPlanningUsage } from './types'

function row(
  scope: string,
  limit: number,
  usedRequests = 0,
  reservedRequests = 0,
): AiPlanningUsage {
  return {
    scope,
    limit,
    usedRequests,
    reservedRequests,
    inFlight: reservedRequests,
    inputTokens: 0,
    outputTokens: 0,
    bucketStart: '2026-12-05T00:00:00.000Z',
  }
}

describe('AI planner quota calculation', () => {
  it('calculates available requests from the lower limit', () => {
    const usage = summarizeUsage([
      row('USER', 3, 1),
      row('ORGANIZATION', 5, 4),
    ])

    expect(usage?.remaining).toBe(1)
    expect(usage?.exhausted).toBe(false)
  })

  it('reports exhausted user quota accurately', () => {
    const usage = summarizeUsage([
      row('USER', 3, 3),
      row('ORGANIZATION', 5, 3),
    ])

    expect(usage?.remaining).toBe(0)
    expect(usage?.exhausted).toBe(true)
    expect(usage?.message).toBe(
      'Daily AI request limit reached (3/3). Your existing plan is safe.',
    )
  })

  it('reports exhausted organization quota', () => {
    const usage = summarizeUsage([
      row('USER', 3, 1),
      row('ORGANIZATION', 5, 5),
    ])

    expect(usage?.remaining).toBe(0)
    expect(usage?.message).toContain(
      'Organization daily AI request limit reached',
    )
  })

  it('includes reserved requests in quota consumption', () => {
    expect(summarizeUsage([
      row('USER', 3, 2, 1),
      row('ORGANIZATION', 5, 2, 1),
    ])?.exhausted).toBe(true)
  })

  it('fails closed when a usage scope is missing', () => {
    expect(summarizeUsage([
      row('USER', 3),
    ])?.exhausted).toBe(true)
  })

  it('fails closed when usage is malformed', () => {
    expect(summarizeUsage([
      row('USER', 3, -1),
      row('ORGANIZATION', 5),
    ])?.exhausted).toBe(true)
  })

  it('fails closed when quota windows do not match', () => {
    expect(summarizeUsage([
      row('USER', 3),
      {
        ...row('ORGANIZATION', 5),
        bucketStart: '2026-12-06T00:00:00.000Z',
      },
    ])?.exhausted).toBe(true)
  })

  it('ignores global usage data', () => {
    const usage = summarizeUsage([
      row('USER', 3),
      row('ORGANIZATION', 5),
      row('GLOBAL', 100),
    ])

    expect(usage?.rows).toHaveLength(2)
    expect(usage?.remaining).toBe(3)
  })

  it('never reports negative remaining requests', () => {
    expect(summarizeUsage([
      row('USER', 3, 4),
      row('ORGANIZATION', 5),
    ])?.remaining).toBe(0)
  })
})
