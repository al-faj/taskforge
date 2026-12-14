import { readAvatar } from './avatar-api'

const MAX_ACTIVE = 2
const MAX_PENDING = 64
const REQUEST_INTERVAL = 1000

type Job = {
  start: () => void
}

const pending = new Set<Job>()

let active = 0
let nextStart = 0
let timer: ReturnType<typeof setTimeout> | undefined

function pump() {
  if (timer !== undefined) {
    clearTimeout(timer)
    timer = undefined
  }

  if (!pending.size || active >= MAX_ACTIVE) return

  const delay = Math.max(0, nextStart - Date.now())

  if (delay > 0) {
    timer = setTimeout(pump, delay)
    return
  }

  const job = pending.values().next().value

  if (!job) return

  pending.delete(job)
  active += 1
  nextStart = Date.now() + REQUEST_INTERVAL

  job.start()
  pump()
}

export function readTeamAvatar(
  userId: string,
  signal: AbortSignal,
): Promise<Blob | null> {
  if (signal.aborted) {
    return Promise.reject(
      new DOMException('Request aborted', 'AbortError'),
    )
  }

  if (pending.size >= MAX_PENDING) {
    return Promise.resolve(null)
  }

  return new Promise((resolve, reject) => {
    const cancel = () => {
      if (pending.delete(job)) {
        reject(new DOMException('Request aborted', 'AbortError'))
        pump()
      }
    }

    const job: Job = {
      start() {
        signal.removeEventListener('abort', cancel)

        const controller = new AbortController()

        const abort = () => controller.abort()

        signal.addEventListener('abort', abort, { once: true })

        if (signal.aborted) controller.abort()

        const deadline = setTimeout(abort, 10_000)

        void readAvatar(userId, controller.signal)
          .then(resolve, reject)
          .finally(() => {
            clearTimeout(deadline)
            signal.removeEventListener('abort', abort)

            active -= 1
            pump()
          })
      },
    }

    pending.add(job)

    signal.addEventListener('abort', cancel, { once: true })

    pump()
  })
}
