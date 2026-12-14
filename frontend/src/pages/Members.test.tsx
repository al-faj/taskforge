import type { SearchTarget } from '../lib/search-target'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { gql } from '@apollo/client'
import { MockedProvider } from '@apollo/client/testing/react'
import { MemoryRouter } from 'react-router-dom'
import Members from './Members'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: 'Alex', email: 'alex@example.test' } }),
}))

const organizations = gql`query MyOrganizations { myOrganizations { id name slug } }`
const organizationMembers = gql`query OrganizationMembers($organizationId: ID!) {
  organizationMembers(organizationId: $organizationId) {
    id role designation user { id name email createdAt avatarVersion }
  }
}`

function show(
  role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE',
  searchTarget?: SearchTarget,
) {
  const mocks = [
    { request: { query: organizations }, result: { data: { myOrganizations: [{ id: 'org-1', name: 'QA Org', slug: 'qa-org' }] } } },
    { request: { query: organizationMembers, variables: { organizationId: 'org-1' } }, result: { data: { organizationMembers: [{ id: 'member-1', role, designation: 'Frontend Engineer', user: { id: 'user-1', name: 'Alex', email: 'alex@example.test', createdAt: '2026-11-20T00:00:00Z', avatarVersion: null,} }, ...(
      searchTarget ? [{
        id: 'member-2',
        designation: 'AI/ML Engineer',
        role: 'EMPLOYEE',
        user: {
          id: 'user-2',
          name: 'Selected Teammate',
          email: 'teammate@example.test',
          createdAt: '2026-11-20T00:00:00Z', avatarVersion: null,
        },
      }] : []
    )] } } },
  ]
  return render(<MemoryRouter><MockedProvider mocks={mocks}><Members searchTarget={searchTarget} /></MockedProvider></MemoryRouter>)
}

describe('organization invitation controls', () => {
  it('uses the shared themed workspace surface', async () => {
    const { container } = show('ADMIN')
    await screen.findByRole('heading', { name: 'QA Org' })
    expect(container.querySelector('main')).toHaveClass(
      'modern-workspace-page',
      'members-page',
    )
  })

  it('allows ADMIN to open the organization invitation form and choose roles', async () => {
    show('ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: /Invite member/i }))
    const dialog = screen.getByRole('dialog', { name: 'Invite a member' })
    expect(within(dialog).getByRole('option', { name: 'Manager' })).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Employee' })).toBeInTheDocument()
  })

  it.each(['MANAGER', 'EMPLOYEE'] as const)('hides invitation controls from %s', async (role) => {
    show(role)
    expect(await screen.findByText(`Your role: ${role}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Invite member/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Invite a member' })).not.toBeInTheDocument()
  })
})


describe('Member search destination', () => {
  it('displays the exact selected member', async () => {
    show('ADMIN', {
      kind: 'members',
      organizationId: 'org-1',
      id: 'user-2',
    })

    expect(await screen.findByText('Selected Teammate'))
      .toBeInTheDocument()

    expect(screen.queryByText('alex@example.test'))
      .not.toBeInTheDocument()
  })
})


afterEach(() => {
  localStorage.removeItem('workbench.members.view')
})

describe('member designations and view preferences', () => {
  it('displays a member designation independently of their role', async () => {
    show('ADMIN')
    expect(await screen.findByText('Frontend Engineer')).toBeInTheDocument()
  })

  it('filters members by designation', async () => {
    show('ADMIN')
    await screen.findByText('Frontend Engineer')

    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'frontend' } })

    expect(screen.getByText('Frontend Engineer')).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'unmatched-title' } })

    expect(screen.getByText('No matching members')).toBeInTheDocument()
  })

  it('switches between grid and list views and saves the preference', async () => {
    const { container } = show('ADMIN')
    await screen.findByText('Frontend Engineer')

    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }))

    expect(container.querySelector('.member-profile-card')).toBeInTheDocument()
    expect(localStorage.getItem('workbench.members.view')).toBe('grid')

    fireEvent.click(screen.getByRole('button', { name: 'List view' }))

    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(localStorage.getItem('workbench.members.view')).toBe('list')
  })

  it('restores the saved grid preference', async () => {
    localStorage.setItem('workbench.members.view', 'grid')

    const { container } = show('ADMIN')
    await screen.findByText('Frontend Engineer')

    expect(container.querySelector('.member-profile-card')).toBeInTheDocument()
  })

  it('allows administrators to open the designation editor', async () => {
    show('ADMIN')

    fireEvent.click(await screen.findByRole('button', {
      name: 'Edit designation for Alex',
    }))

    expect(screen.getByRole('dialog', {
      name: 'Edit designation',
    })).toBeInTheDocument()

    expect(screen.getByLabelText('Job title')).toHaveValue('Frontend Engineer')
  })

  it.each(['MANAGER', 'EMPLOYEE'] as const)(
    'does not expose designation management to %s',
    async (role) => {
      show(role)
      await screen.findByText('Frontend Engineer')

      expect(screen.queryByRole('button', {
        name: 'Edit designation for Alex',
      })).not.toBeInTheDocument()
    },
  )

  it('offers an optional designation when inviting a member', async () => {
    show('ADMIN')

    fireEvent.click(await screen.findByRole('button', {
      name: /Invite member/i,
    }))

    expect(screen.getByLabelText('Designation (optional)'))
      .not.toBeRequired()
  })
})
