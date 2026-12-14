export type SearchTarget = {
  kind: 'projects' | 'tasks' | 'members'
  organizationId: string
  id: string
  projectId?: string
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
}

export function readSearchTarget(
  value: unknown,
): SearchTarget | undefined {
  if (!value || typeof value !== 'object') return undefined

  const target = value as Record<string, unknown>

  if (
    target.kind !== 'projects' &&
    target.kind !== 'tasks' &&
    target.kind !== 'members'
  ) return undefined

  if (
    !isUuid(target.organizationId) ||
    !isUuid(target.id)
  ) return undefined

  if (target.kind === 'tasks') {
    if (!isUuid(target.projectId)) return undefined

    return {
      kind: target.kind,
      organizationId: target.organizationId,
      id: target.id,
      projectId: target.projectId,
    }
  }

  return {
    kind: target.kind,
    organizationId: target.organizationId,
    id: target.id,
  }
}
