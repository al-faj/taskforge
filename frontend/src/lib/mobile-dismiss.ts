// Only opt-in, dismissible mobile surfaces use this helper.
export function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(max-width: 640px)').matches
}

export function canDismissMobile(dirty = false): boolean {
  return !dirty || window.confirm('Discard unsaved changes?')
}

// Native dialog backdrop events are retargeted to the dialog itself.
export function isNativeBackdrop(event: {
  target: EventTarget | null
  currentTarget: HTMLDialogElement
  clientX: number
  clientY: number
}): boolean {
  if (event.target !== event.currentTarget) return false
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientX < rect.left || event.clientX > rect.right
    || event.clientY < rect.top || event.clientY > rect.bottom
}
