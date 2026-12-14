import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DirectoryAvatar } from './DirectoryAvatar'
import type { AvatarDirectory } from './avatar-directory'

vi.mock('./TeamAvatar', () => ({
  TeamAvatar: (props: { authorized: boolean; userId: string; avatarVersion?: string | null }) =>
    <span data-testid="avatar" data-authorized={String(props.authorized)} data-user={props.userId} data-version={props.avatarVersion ?? ''} />,
}))

const directory: AvatarDirectory = {
  organizationId: 'org-a', viewerId: 'viewer', authorized: true,
  people: new Map([['a', { id: 'a', name: 'Alex', avatarVersion: 'version-a' }], ['b', { id: 'b', name: 'Alex', avatarVersion: 'version-b' }]]),
}

describe('directory avatar identity and scope', () => {
  it('uses the exact user ID, not a matching name', () => {
    render(<DirectoryAvatar directory={directory} userId="b" name="Alex" showName />)
    expect(screen.getByTestId('avatar')).toHaveAttribute('data-version', 'version-b')
  })
  it('does not authorize a former or unknown member', () => {
    render(<DirectoryAvatar directory={directory} userId="former" name="Alex" />)
    expect(screen.getByTestId('avatar')).toHaveAttribute('data-authorized', 'false')
  })
  it('does not authorize photos when the directory is denied', () => {
    render(<DirectoryAvatar directory={{ ...directory, authorized: false }} userId="a" />)
    expect(screen.getByTestId('avatar')).toHaveAttribute('data-authorized', 'false')
  })
})
