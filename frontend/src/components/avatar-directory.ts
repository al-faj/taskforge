import { gql } from '@apollo/client'
import { useQuery } from '@apollo/client/react'
import { getAccessToken } from '../lib/auth-tokens'

export const AVATAR_DIRECTORY = gql`
  query AvatarDirectory($organizationId: ID!) {
    organizationMembers(organizationId: $organizationId) {
      id
      user { id name avatarVersion }
    }
  }
`
export type AvatarPerson = { id: string; name: string; avatarVersion: string | null }
export type AvatarDirectory = {
  organizationId: string
  viewerId?: string
  people: ReadonlyMap<string, AvatarPerson>
  authorized: boolean
}

export function useAvatarDirectory(organizationId: string, viewerId?: string): AvatarDirectory {
  const enabled = Boolean(organizationId && viewerId && getAccessToken())
  const { data, error, loading, variables } = useQuery<{
    organizationMembers: { id: string; user: AvatarPerson }[]
  }>(AVATAR_DIRECTORY, {
    variables: { organizationId },
    skip: !enabled,
    fetchPolicy: 'no-cache',
    pollInterval: enabled ? 60_000 : 0,
    notifyOnNetworkStatusChange: true,
  })
  const members = data?.organizationMembers ?? []
  const authorized = enabled && !error && !loading &&
    variables?.organizationId === organizationId &&
    members.some(member => member.user.id === viewerId)
  return {
    organizationId, viewerId, authorized,
    people: new Map(authorized ? members.map(member => [member.user.id, member.user]) : []),
  }
}
