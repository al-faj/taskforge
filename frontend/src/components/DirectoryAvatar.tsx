import { TeamAvatar } from './TeamAvatar'
import type { AvatarDirectory } from './avatar-directory'

export function DirectoryAvatar({ directory, userId, name, className, showName = false }: {
  directory?: AvatarDirectory
  userId?: string | null
  name?: string | null
  className?: string
  showName?: boolean
}) {
  const person = userId ? directory?.people.get(userId) : undefined
  const label = person?.name || name || 'Team member'
  return <span className="inline-flex min-w-0 items-center gap-2">
    <TeamAvatar
      userId={userId ?? ''}
      name={label}
      viewerId={directory?.viewerId}
      organizationId={directory?.organizationId ?? ''}
      avatarVersion={person?.avatarVersion}
      authorized={Boolean(directory?.authorized && person)}
      className={className ?? 'size-6 shrink-0 border border-teal-500/20 bg-teal-500/10 text-[10px] font-medium text-teal-400'}
    />
    {showName && <span className="truncate" title={label}>{label}</span>}
  </span>
}
