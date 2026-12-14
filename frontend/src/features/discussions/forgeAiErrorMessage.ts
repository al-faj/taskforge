/** Safe, fixed user-facing errors. Never display raw provider/GraphQL internals. */
export function forgeAiErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (/AI assistant usage limit reached/i.test(message)) {
    return 'TaskForge AI usage limit reached. Requests share per-minute and daily quotas across AI features. Please try again later. Daily quota buckets reset at 00:00 UTC (05:30 IST).'
  }
  if (/AI assistant project consent required|External AI processing requires acknowledgement/i.test(message)) {
    return 'AI analysis requires project consent and your privacy acknowledgement. Check the project AI settings before trying again.'
  }
  if (/Too Many Requests|ThrottlerException/i.test(message)) {
    return 'Too many AI requests in a short time. Please try again after a minute.'
  }
  if (/AI assistant temporarily unavailable/i.test(message)) {
    return 'Forge AI is temporarily unavailable. Please try again later.'
  }
  return 'Forge AI could not analyze this conversation. Please check access, provider availability, or usage limits.'
}
