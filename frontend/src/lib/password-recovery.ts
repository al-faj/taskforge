type RecoveryOutcome =
  | 'success'
  | 'invalid'
  | 'throttled'
  | 'unavailable'

type RecoveryOperation = 'forgotPassword' | 'resetPassword'

const endpoint =
  import.meta.env.VITE_GRAPHQL_URL ||
  'http://localhost:3000/graphql'

const operations = {
  forgotPassword: `
    mutation ForgotPassword($input: ForgotPasswordInput!) {
      forgotPassword(input: $input)
    }
  `,
  resetPassword: `
    mutation ResetPassword($input: ResetPasswordInput!) {
      resetPassword(input: $input)
    }
  `,
}

async function request(
  operation: RecoveryOperation,
  input: Record<string, string>,
): Promise<RecoveryOutcome> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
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
      data?: Partial<Record<RecoveryOperation, boolean>>
      errors?: Array<{
        message?: string
        extensions?: { code?: string }
      }>
    } | null

    if (payload?.errors?.length) {
      if (payload.errors.some(error =>
        error.extensions?.code === 'TOO_MANY_REQUESTS',
      )) {
        return 'throttled'
      }

      if (
        operation === 'resetPassword' &&
        payload.errors.some(error =>
          error.message === 'Invalid or expired password reset token',
        )
      ) {
        return 'invalid'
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

export function requestPasswordReset(email: string) {
  return request('forgotPassword', { email })
}

export function resetPassword(token: string, password: string) {
  return request('resetPassword', { token, password })
}

export function readResetToken(hash: string): string {
  return /^#token=([a-f0-9]{64})$/.exec(hash)?.[1] ?? ''
}
