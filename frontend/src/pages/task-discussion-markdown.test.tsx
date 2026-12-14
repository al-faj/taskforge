import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { renderDiscussionMarkdown, safeDiscussionHref } from './task-discussion-markdown'

describe('task discussion Markdown safety', () => {
  it('preserves valid links and renders labels as text', () => {
    render(<>{renderDiscussionMarkdown('[<img src=x>](https://example.test/docs?a=1&b=2)')}</>)
    const anchor = screen.getByRole('link', { name: '<img src=x>' })
    expect(anchor).toHaveAttribute('href', 'https://example.test/docs?a=1&b=2')
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer')
    expect(document.querySelector('img')).toBeNull()
  })
  it.each(['javascript:alert(1)', 'data:text/html,hello', '//example.test', 'https://', 'https://example.test/<img>', 'https://example.test/\\evil', 'https://example.test/hello world'])('rejects unsafe or malformed link %s', value => {
    expect(safeDiscussionHref(value)).toBeNull()
  })
  it('renders unsafe Markdown links and HTML as literal text', () => {
    const text = '[bad](javascript:alert(1)) <img src=x onerror=alert(1)>'
    render(<>{renderDiscussionMarkdown(text)}</>)
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
    expect(document.querySelector('img')).toBeNull()
  })
  it('keeps malformed HTTP links as text', () => {
    render(<>{renderDiscussionMarkdown('[bad](https://[invalid)')}</>)
    expect(screen.getByText('[bad](https://[invalid)')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })
  it('preserves emphasis and inline code', () => {
    render(<>{renderDiscussionMarkdown('**bold** *italic* `code`')}</>)
    expect(screen.getByText('bold').tagName).toBe('STRONG')
    expect(screen.getByText('italic').tagName).toBe('EM')
    expect(screen.getByText('code').tagName).toBe('CODE')
  })
})
