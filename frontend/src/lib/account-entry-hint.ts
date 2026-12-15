// UX preference only. Never use this flag for identity, authorization, or account lookup.
export const ACCOUNT_ENTRY_HINT_KEY = 'taskforge-returning-account'
let rememberedInMemory = false

export function rememberAccountEntry(): void {
  rememberedInMemory = true
  try { localStorage.setItem(ACCOUNT_ENTRY_HINT_KEY, '1') } catch { /* storage is optional */ }
}

export function hasAccountEntryHint(): boolean {
  try { return localStorage.getItem(ACCOUNT_ENTRY_HINT_KEY) === '1' } catch { return rememberedInMemory }
}
