import { describe, expect, it } from 'vitest'
import { readSearchTarget } from './search-target'

const target = {
  kind: 'tasks',
  organizationId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  id: '33333333-3333-4333-8333-333333333333',
}

describe('Search navigation targets', () => {
  it('accepts an exact task destination', () => {
    expect(readSearchTarget(target)).toEqual(target)
  })

  it('rejects unrecognized destinations', () => {
    expect(readSearchTarget({
      ...target,
      kind: 'https://example.invalid',
    })).toBeUndefined()
  })

  it('rejects malformed organization IDs', () => {
    expect(readSearchTarget({
      ...target,
      organizationId: 'invalid',
    })).toBeUndefined()
  })

  it('rejects malformed resource IDs', () => {
    expect(readSearchTarget({
      ...target,
      id: '../../settings',
    })).toBeUndefined()
  })

  it('requires a project ID for task destinations', () => {
    expect(readSearchTarget({
      ...target,
      projectId: undefined,
    })).toBeUndefined()
  })

  it('does not carry unnecessary resource properties', () => {
    expect(readSearchTarget({
      ...target,
      kind: 'members',
      unexpected: 'private data',
    })).toEqual({
      kind: 'members',
      organizationId: target.organizationId,
      id: target.id,
    })
  })
})
