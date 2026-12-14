import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

const options = [
  { value: 'ALL', label: 'All', tone: 'blue' },
  { value: 'ACTIVE', label: 'Active', tone: 'green' },
  { value: 'ARCHIVED', label: 'Archived', tone: 'muted' },
] as const

export default function ProjectStatusFilter({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const root = useRef<HTMLDivElement>(null)
  const listId = useId()

  const selected = Math.max(
    0,
    options.findIndex(option => option.value === value)
  )

  useEffect(() => {
    if (!open) return

    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        setOpen(false)
      }
    }

    document.addEventListener('pointerdown', outside)

    return () => {
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])

  function choose(index: number) {
    onChange(options[index].value)
    setOpen(false)
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()

        if (!open) {
          setActive(selected)
          setOpen(true)
        } else {
          const step = event.key === 'ArrowDown' ? 1 : -1

          setActive(previous =>
            (previous + step + options.length) % options.length
          )
        }
        break

      case 'Enter':
      case ' ':
        event.preventDefault()

        if (open) {
          choose(active)
        } else {
          setActive(selected)
          setOpen(true)
        }
        break

      case 'Home':
      case 'End':
        if (open) {
          event.preventDefault()
          setActive(event.key === 'Home' ? 0 : options.length - 1)
        }
        break

      case 'Escape':
        if (open) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }
        break

      case 'Tab':
        setOpen(false)
        break
    }
  }

  return (
    <div
      ref={root}
      className="tf-status-filter"
      data-open={open}
    >
      <button
        type="button"
        role="combobox"
        aria-label="Filter projects by status"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open ? `${listId}-${active}` : undefined
        }
        className="tf-status-trigger"
        onKeyDown={handleKey}
        onBlur={() => setOpen(false)}
        onClick={() => {
          setActive(selected)
          setOpen(!open)
        }}
      >
        <span className="tf-status-label">Status</span>

        <span className="tf-status-value">
          {options[selected].label}
        </span>

        <svg
          className="tf-status-chevron"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="m7 10 5 5 5-5" />
        </svg>
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Project statuses"
          className="tf-status-menu"
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={value === option.value}
              data-highlighted={active === index}
              className="tf-status-option"
              onPointerMove={() => setActive(index)}
              onPointerDown={event => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span
                className="tf-status-dot"
                data-tone={option.tone}
                aria-hidden="true"
              />

              <span>{option.label}</span>

              {value === option.value && (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="m5 12 4 4L19 6" />
                </svg>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
