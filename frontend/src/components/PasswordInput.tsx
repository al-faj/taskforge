import { useState, type ComponentPropsWithoutRef } from 'react'

// Preserve the native input contract, including labels, autocomplete and validation.
export default function PasswordInput(props: ComponentPropsWithoutRef<'input'>) {
  const [revealed, setRevealed] = useState(false)
  const visible = revealed && !props.disabled && props.value !== ''
  return (
    <span className="tf-password-field" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setRevealed(false)
    }}>
      <input {...props} type={visible ? 'text' : 'password'}
        className={`${props.className ?? ''} tf-password-input`}
        autoCapitalize="none" spellCheck={false}
        onChange={event => {
          if (event.target.value === '' || props.value === '') setRevealed(false)
          props.onChange?.(event)
        }}
      />
      <button type="button" className="tf-password-toggle"
        disabled={props.disabled || props.value === ''}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-controls={props.id}
        onClick={() => setRevealed(value => !value)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {visible ? <>
            <path d="M3 3l18 18M10.5 10.5a2 2 0 0 0 3 3M6.7 6.7C4.5 8.1 2.9 10.1 2 12c2.1 4.3 5.7 7 10 7 1.8 0 3.5-.5 5-1.4M10.3 5.1A11 11 0 0 1 12 5c4.3 0 7.9 2.7 10 7a15 15 0 0 1-2.3 3.3" />
          </> : <>
            <path d="M2 12c2.1-4.3 5.7-7 10-7s7.9 2.7 10 7c-2.1 4.3-5.7 7-10 7S4.1 16.3 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </>}
        </svg>
      </button>
    </span>
  )
}
