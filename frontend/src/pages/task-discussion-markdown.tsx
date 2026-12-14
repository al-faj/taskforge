import type { ReactNode } from 'react'

// Treat stored comments as untrusted, including links written outside the editor.
// React renders labels as text; only parsed HTTP(S) destinations are permitted.
export function safeDiscussionHref(value: string): string | null {
  if (!/^https?:\/\//u.test(value) || /[\s<>"`\\]/u.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.href
  } catch {
    return null
  }
}

export function renderDiscussionMarkdown(content: string): ReactNode {
  // Safe, deliberately small Markdown subset; React escapes all plain text.
  const token = /(\*\*\*[^\n]+?\*\*\*|\*\*[^\n]+?\*\*|\*[^*\n]+?\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g
  return content.split(token).map((part, index) => {
    if (part.startsWith('***') && part.endsWith('***') && part.length > 6) {
      return <strong key={index}><em>{renderDiscussionMarkdown(part.slice(3, -3))}</em></strong>
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{renderDiscussionMarkdown(part.slice(2, -2))}</strong>
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={index}>{renderDiscussionMarkdown(part.slice(1, -1))}</em>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={index} className="tf-thread-inline-code">{part.slice(1, -1)}</code>
    }
    const link = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part)
    if (link) {
      const href = safeDiscussionHref(link[2] ?? '')
      if (href !== null) {
        return <a key={index} href={href} target="_blank" rel="noopener noreferrer">{link[1]}</a>
      }
    }
    return part
  })
}
