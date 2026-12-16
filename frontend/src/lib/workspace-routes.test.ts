import { afterEach, describe, expect, it, vi } from 'vitest'
import { prefetchWorkspaceRoute } from './workspace-routes'

const loaded = vi.hoisted(() => ({
  dashboard: vi.fn(),
  projects: vi.fn(),
}))

vi.mock('../pages/Dashboard', () => {
  loaded.dashboard()
  return { default: () => null }
})

vi.mock('../pages/Projects', () => {
  loaded.projects()
  return { default: () => null }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Workspace route prefetching', () => {
  it('respects connection restrictions and loads only the intended route', async () => {
    vi.stubGlobal('navigator', {
      connection: { saveData: true, effectiveType: '4g' },
    })

    prefetchWorkspaceRoute('/dashboard')
    await vi.dynamicImportSettled()

    expect(loaded.dashboard).not.toHaveBeenCalled()

    vi.stubGlobal('navigator', {
      connection: { saveData: false, effectiveType: '2g' },
    })

    prefetchWorkspaceRoute('/dashboard')
    await vi.dynamicImportSettled()

    expect(loaded.dashboard).not.toHaveBeenCalled()

    vi.stubGlobal('navigator', {
      connection: { saveData: false, effectiveType: '4g' },
    })

    prefetchWorkspaceRoute('/unknown')
    await vi.dynamicImportSettled()

    expect(loaded.dashboard).not.toHaveBeenCalled()
    expect(loaded.projects).not.toHaveBeenCalled()

    prefetchWorkspaceRoute('/dashboard')
    prefetchWorkspaceRoute('/dashboard')

    await vi.dynamicImportSettled()

    expect(loaded.dashboard).toHaveBeenCalledOnce()
    expect(loaded.projects).not.toHaveBeenCalled()
  })
})
