export type Theme = 'light' | 'dark'

export const THEME_KEY = 'taskforge-theme'

export function readTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#080808' : '#FAFAFC')
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // The current tab still switches theme when storage is unavailable.
  }
}
