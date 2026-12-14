const listeners = new Set<() => void>()

export function onSessionChanged(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function notifySessionChanged() {
  for (const listener of [...listeners]) {
    listener()
  }
}
