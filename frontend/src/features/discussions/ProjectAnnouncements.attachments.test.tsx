import { MockedProvider } from '@apollo/client/testing/react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectAnnouncements from './ProjectAnnouncements'
import { ANNOUNCEMENTS, CREATE_ANNOUNCEMENT } from './project-announcements.graphql'
import { uploadDiscussionFile } from './discussion-attachment-api'

vi.mock('./discussion-attachment-api', async importOriginal => {
  const actual = await importOriginal<typeof import('./discussion-attachment-api')>()
  return { ...actual, attachmentsEnabled: true, assertAttachmentSession: vi.fn(), uploadDiscussionFile: vi.fn(), listDiscussionFiles: vi.fn(async () => []) }
})
const ORG = '30000000-0000-4000-8000-000000000001'
const PROJECT = '30000000-0000-4000-8000-000000000002'
const USER = '30000000-0000-4000-8000-000000000003'
const PUBLISH = '30000000-0000-4000-8000-000000000004'
const FILE = '30000000-0000-4000-8000-000000000005'
const query = {
  request: { query: ANNOUNCEMENTS, variables: { input: { organizationId: ORG, projectId: PROJECT, first: 20 } } },
  result: { data: { projectAnnouncements: { items: [], hasMore: false, nextCursor: null } } },
  maxUsageCount: Infinity,
}
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })
describe('announcement attachments', () => {
  it('stages an attachment and publishes with its ID and an empty body', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(PUBLISH)
    vi.mocked(uploadDiscussionFile).mockResolvedValue({ id: FILE, fileName: 'update.txt', contentType: 'text/plain', sizeBytes: 2, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    const result = vi.fn(() => ({ data: { createProjectAnnouncement: { id: PUBLISH } } }))
    const create = { request: { query: CREATE_ANNOUNCEMENT, variables: { input: { clientMutationId: PUBLISH, organizationId: ORG, projectId: PROJECT, title: 'File update', body: '', priority: 'NORMAL', pinned: false, attachmentIds: [FILE] } } }, result }
    const { container } = render(<MockedProvider mocks={[query, create]}><ProjectAnnouncements organizationId={ORG} projectId={PROJECT} userId={USER} role="MANAGER" /></MockedProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'New announcement' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'File update' } })
    const input = container.querySelector('input[type="file"]')!
    fireEvent.change(input, { target: { files: [new File(['hi'], 'update.txt', { type: 'text/plain' })] } })
    expect(screen.getByText('update.txt')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    await waitFor(() => expect(result).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Publish announcement' })).not.toBeInTheDocument())
    expect(uploadDiscussionFile).toHaveBeenCalledWith({ organizationId: ORG, projectId: PROJECT, kind: 'ANNOUNCEMENT' }, expect.any(File), expect.any(Number), expect.any(AbortSignal), expect.any(Function))
  })
  it('does not expose the attachment publisher to employees', async () => {
    render(<MockedProvider mocks={[query]}><ProjectAnnouncements organizationId={ORG} projectId={PROJECT} userId={USER} role="EMPLOYEE" /></MockedProvider>)
    await screen.findByText('No announcements yet')
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New announcement' })).not.toBeInTheDocument()
  })
})
