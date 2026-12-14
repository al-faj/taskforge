const STORAGE_KEY = 'workbench_refresh_cooldown'
const COOLDOWN_MS = 60_000

type Cooldown = {
  until: number
  automaticRetryUsed: boolean
}

let memory: Cooldown | null = null
let storageFailed = false

function readCooldown(): Cooldown | null {
  if (storageFailed) return memory

  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)

    if (!raw) {
      memory = null
      return null
    }

    const value = JSON.parse(raw) as Partial<Cooldown> | null

    if (
      !value ||
      typeof value.until !== 'number' ||
      !Number.isSafeInteger(value.until) ||
      value.until <= 0 ||
      typeof value.automaticRetryUsed !== 'boolean'
    ) {
      return null
    }

    memory = {
      until: value.until,
      automaticRetryUsed: value.automaticRetryUsed,
    }

    return memory
  } catch {
    return memory
  }
}

function writeCooldown(value: Cooldown | null): void {
  memory = value

  try {
    if (value) {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    } else {
      sessionStorage.removeItem(STORAGE_KEY)
    }

    storageFailed = false
  } catch {
    storageFailed = true
  }
}

export function markRefreshRateLimited(): void {
  writeCooldown({
    until: Date.now() + COOLDOWN_MS,
    automaticRetryUsed: readCooldown()?.automaticRetryUsed ?? false,
  })
}

export function getRefreshCooldownSeconds(): number {
  const value = readCooldown()
  if (!value) return 0

  return Math.max(0, Math.ceil((value.until - Date.now()) / 1000))
}

export function claimAutomaticRefreshRetry(): boolean {
  const value = readCooldown()

  if (
    !value ||
    value.automaticRetryUsed ||
    value.until > Date.now()
  ) {
    return false
  }

  writeCooldown({ ...value, automaticRetryUsed: true })
  return true
}

export function clearRefreshCooldown(): void {
  writeCooldown(null)
}
