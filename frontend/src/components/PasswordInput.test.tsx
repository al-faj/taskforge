import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PasswordInput from './PasswordInput'

function Form({ onSubmit }: { onSubmit: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  return <form onSubmit={event => { event.preventDefault(); onSubmit() }}>
    <label htmlFor="first">Password</label>
    <PasswordInput id="first" name="password" autoComplete="new-password" required
      value={password} onChange={event => setPassword(event.target.value)} />
    <label htmlFor="second">Confirmation</label>
    <PasswordInput id="second" autoComplete="new-password" value={confirmation}
      onChange={event => setConfirmation(event.target.value)} />
    <button type="submit">Save</button>
  </form>
}

describe('PasswordInput', () => {
  it('masks by default, toggles without submitting or changing value, and hides on leaving the field', async () => {
    const user = userEvent.setup()
    const submit = vi.fn()
    render(<Form onSubmit={submit} />)
    const input = screen.getByLabelText('Password', { exact: true })
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveAttribute('autocomplete', 'new-password')
    await user.type(input, 'Synthetic123!')
    await user.click(screen.getAllByRole('button', { name: 'Show password' })[0]!)
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveValue('Synthetic123!')
    expect(submit).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(input).toHaveAttribute('type', 'password')
    await user.click(screen.getAllByRole('button', { name: 'Show password' })[0]!)
    await user.click(screen.getByLabelText('Confirmation'))
    expect(input).toHaveAttribute('type', 'password')
  })
  it('keeps separate fields independent and preserves disabled state', async () => {
    const user = userEvent.setup()
    render(<><PasswordInput id="a" aria-label="First" defaultValue="secret" />
      <PasswordInput id="b" aria-label="Second" defaultValue="other" disabled /></>)
    const toggles = screen.getAllByRole('button', { name: 'Show password' })
    expect(toggles[1]).toBeDisabled()
    await user.click(toggles[0]!)
    expect(screen.getByLabelText('First')).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('Second')).toHaveAttribute('type', 'password')
  })
})
