import { MockedProvider } from '@apollo/client/testing/react'
import type { MockedResponse } from '@apollo/client/testing'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectAnnouncements from './ProjectAnnouncements'
import { ANNOUNCEMENTS, CREATE_ANNOUNCEMENT } from './project-announcements.graphql'

const ORG = '30000000-0000-4000-8000-000000000001'
const PROJECT = '30000000-0000-4000-8000-000000000002'
const USER = '30000000-0000-4000-8000-000000000003'
const ANNOUNCEMENT = '30000000-0000-4000-8000-000000000004'
const CREATED = '30000000-0000-4000-8000-000000000005'

const announcement = {
  id: ANNOUNCEMENT,
  organizationId: ORG,
  projectId: PROJECT,
  authorId: USER,
  title: 'Release window',
  body: '<b>Rendered as text, not HTML</b>',
  priority: 'IMPORTANT',
  pinned: true,
  editedById: null,
  pinnedById: USER,
  createdAt: '2026-12-14T06:00:00.000Z',
  updatedAt: '2026-12-14T06:00:00.000Z',
  author: { id: USER, name: 'Synthetic Manager' },
}

function queryMock(items = [announcement]) {
  return {
    request: {
      query: ANNOUNCEMENTS,
      variables: { input: { organizationId: ORG, projectId: PROJECT, first: 20 } },
    },
    result: { data: { projectAnnouncements: { items, hasMore: false, nextCursor: null } } },
    maxUsageCount: Infinity,
  }
}

function show(role?: 'ADMIN' | 'MANAGER' | 'EMPLOYEE', mocks: ReadonlyArray<MockedResponse> = [queryMock()]) {
  return render(<MockedProvider mocks={mocks}>
    <ProjectAnnouncements organizationId={ORG} projectId={PROJECT} userId={USER} role={role} />
  </MockedProvider>)
}

afterEach(() => vi.restoreAllMocks())

describe('Project announcements panel', () => {
  it('renders safe announcement text and no write controls for employees', async () => {
    show('EMPLOYEE')
    expect(await screen.findByRole('heading', { name: 'Release window' })).toBeInTheDocument()
    expect(screen.getByText('<b>Rendered as text, not HTML</b>')).toBeInTheDocument()
    expect(document.querySelector('.tf-announcement-body b')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New announcement' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unpin' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('fails closed when membership identity is unavailable', async () => {
    show(undefined)
    expect(await screen.findByRole('heading', { name: 'Release window' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New announcement' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unpin' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('lets a manager publish through an accessible form with a stable retry id', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(CREATED)
    const create = {
      request: {
        query: CREATE_ANNOUNCEMENT,
        variables: { input: {
          clientMutationId: CREATED,
          organizationId: ORG,
          projectId: PROJECT,
          title: 'Team update',
          body: 'Please review the rollout plan.',
          priority: 'CRITICAL',
          pinned: true,
        } },
      },
      result: { data: { createProjectAnnouncement: { id: CREATED } } },
    }
    show('MANAGER', [queryMock(), create, queryMock()])
    fireEvent.click(await screen.findByRole('button', { name: 'New announcement' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Team update' } })
    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Please review the rollout plan.' } })
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'CRITICAL' } })
    fireEvent.click(screen.getByLabelText('Pin'))
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Publish announcement' })).not.toBeInTheDocument())
  })

  it('supports Escape to close the create form', async () => {
    show('ADMIN')
    fireEvent.click(await screen.findByRole('button', { name: 'New announcement' }))
    const title = screen.getByLabelText('Title')
    fireEvent.keyDown(title, { key: 'Escape' })
    expect(screen.queryByRole('heading', { name: 'Publish announcement' })).not.toBeInTheDocument()
  })
})
