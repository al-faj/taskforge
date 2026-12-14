import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { HomeHeroHeading } from './Home'

describe('Static landing hero heading', () => {
  it('displays the complete headline immediately', () => {
    render(<HomeHeroHeading />)

    expect(screen.getByRole('heading', {
      level: 1,
      name: 'Ship projects faster with AI that keeps your team in sync',
    })).toBeVisible()
  })

  it('does not use typewriter glyphs or blinking cursors', () => {
    const { container } = render(<HomeHeroHeading />)

    expect(container.querySelector('[data-typed]')).toBeNull()
    expect(container.querySelector('.home-typed-glyph')).toBeNull()
    expect(container.querySelector('.home-blinking-dot')).toBeNull()
  })
})
