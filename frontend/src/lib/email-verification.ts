export type VerificationOutcome =
  | 'success'
  | 'invalid'
  | 'incorrect-password'
  | 'throttled'
  | 'unavailable'

type Operation = 'requestEmailVerification' | 'verifyEmail'

const endpoint =
  import.meta.env.VITE_GRAPHQL_URL ||
  'http://localhost:3000/graphql'

const operations = {
  requestEmailVerification: `
    mutation RequestEmailVerification($input: ForgotPasswordInput!) {
      requestEmailVerification(input: $input)
    }
  `,
  verifyEmail: `
    mutation VerifyEmail($input: VerifyEmailInput!) {
      verifyEmail(input: $input)
    }
  `,
}

async function request(
  operation: Operation,
  input: Record<string, string>,
): Promise<VerificationOutcome> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        query: operations[operation],
        variables: { input },
      }),
    })

    if (response.status === 429) return 'throttled'

    const payload = await response.json() as {
      data?: Partial<Record<Operation, boolean>>
      errors?: Array<{
        message?: string
        extensions?: { code?: string }
      }>
    } | null

    if (payload?.errors?.length) {
      if (payload.errors.some(error =>
        error.extensions?.code === 'TOO_MANY_REQUESTS',
      )) return 'throttled'

      if (operation === 'verifyEmail') {
        if (payload.errors.some(error =>
          error.message === 'Invalid or expired email verification token',
        )) return 'invalid'

        if (payload.errors.some(error =>
          error.message === 'Invalid email or password',
        )) return 'incorrect-password'
      }

      return 'unavailable'
    }

    return response.ok && payload?.data?.[operation] === true
      ? 'success'
      : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export function requestEmailVerification(email: string) {
  return request('requestEmailVerification', { email })
}

export function verifyEmail(token: string, password: string) {
  return request('verifyEmail', { token, password })
}
