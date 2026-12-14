import type { AiPlanningUsage } from './types'

export function summarizeUsage(usage?: AiPlanningUsage[]) {
  if (!usage) return null

  const user = usage.find((row) => row.scope === 'USER')
  const organization = usage.find((row) => row.scope === 'ORGANIZATION')

  const valid = (row: AiPlanningUsage | undefined) =>
    row !== undefined &&
    Number.isInteger(row.limit) &&
    row.limit > 0 &&
    Number.isInteger(row.usedRequests) &&
    row.usedRequests >= 0 &&
    Number.isInteger(row.reservedRequests) &&
    row.reservedRequests >= 0

  if (
    !user ||
    !organization ||
    !valid(user) ||
    !valid(organization) ||
    user.bucketStart !== organization.bucketStart
  ) {
    return {
      rows: [],
      remaining: 0,
      exhausted: true,
      message: 'AI usage could not be verified. Refresh before submitting.',
    }
  }

  const available = (row: AiPlanningUsage) =>
    Math.max(0, row.limit - row.usedRequests - row.reservedRequests)

  const remaining = Math.min(
    available(user),
    available(organization),
  )

  const message = available(user) === 0
    ? `Daily AI request limit reached (${user.usedRequests + user.reservedRequests}/${user.limit}). Your existing plan is safe.`
    : available(organization) === 0
      ? `Organization daily AI request limit reached (${organization.usedRequests + organization.reservedRequests}/${organization.limit}). Your existing plan is safe.`
      : ''

  return {
    rows: [user, organization],
    remaining,
    exhausted: remaining === 0,
    message,
  }
}
