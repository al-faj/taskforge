import { Avatar } from './Avatar'

type Props = {
  userId: string
  name: string
  viewerId?: string
  organizationId: string
  avatarVersion?: string | null
  authorized: boolean
  className?: string
}

export function TeamAvatar({
  userId,
  name,
  viewerId,
  organizationId,
  avatarVersion,
  authorized,
  className,
}: Props) {
  const ownPhoto = viewerId === userId

  const enabled = Boolean(
    viewerId &&
    authorized &&
    organizationId &&
    (ownPhoto || avatarVersion),
  )

  return (
    <Avatar
      userId={userId}
      name={name}
      className={className}
      enabled={enabled}
      lazy={!ownPhoto}
      scope={ownPhoto ? '' : JSON.stringify([
        organizationId,
        avatarVersion,
      ])}
    />
  )
}
