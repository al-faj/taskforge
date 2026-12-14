import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { AuthShowcase } from './AuthShowcase'

describe('Authentication photo showcase', () => {
  it('keeps the home link and all four local photo assets', () => {
    const { container } = render(<MemoryRouter><AuthShowcase /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'TaskForge Home' })).toHaveAttribute('href', '/')
    const sources = Array.from(container.querySelectorAll('.tf-auth-slide img')).map(img => img.getAttribute('src'))
    expect(new Set(sources).size).toBe(4)
    expect(sources.every(src => src?.includes('taskforge-auth-photos/'))).toBe(true)
    expect(sources.every(src => !src?.startsWith('https:'))).toBe(true)
  })
  it('pauses and resumes without submitting a form', () => {
    const { container } = render(<MemoryRouter><AuthShowcase /></MemoryRouter>)
    const pause = screen.getByRole('button', { name: 'Pause product showcase' })
    expect(pause).toHaveAttribute('type', 'button')
    fireEvent.click(pause)
    expect(container.querySelector('.tf-auth-carousel')).toHaveAttribute('data-paused', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Play product showcase' }))
    expect(container.querySelector('.tf-auth-carousel')).toHaveAttribute('data-paused', 'false')
  })
})
