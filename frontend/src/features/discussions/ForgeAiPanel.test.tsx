import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ForgeAiPanel from './ForgeAiPanel'

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }))
vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({ mutate }),
  useQuery: () => ({ data: { aiAssistantStatus: { enabled: true, canManageConsent: false }, taskComments: { items: [], hasMore: false } }, loading: false, refetch: vi.fn() }),
}))
vi.mock('../../lib/auth-tokens', () => ({ getSessionVersion: () => 1 }))

const props = { organizationId: 'org', projectId: 'project', projectName: 'Test project', onClose: vi.fn(), onJumpToMessage: vi.fn() }
function show(taskId?: string) {
  return render(<MemoryRouter><ForgeAiPanel {...props} taskId={taskId} taskTitle={taskId ? 'Test task' : undefined} /></MemoryRouter>)
}
beforeEach(() => { mutate.mockReset() })

describe('Forge AI scopes', () => {
  it('opens General in project mode with mandatory acknowledgement and a project-specific mutation', async () => {
    mutate.mockResolvedValue({ data: { analyzeForgeProject: {
      answer: 'QA pending', citedCommentIds: [], insufficientContext: false,
      reviewedMessages: 2, hasEarlierMessages: true, truncatedMessages: false,
      citations: [{ kind: 'ANNOUNCEMENT', sourceId: 'notice', taskId: null, parentId: null, label: 'Release' }],
    } } })
    show()
    expect(screen.getByLabelText('Forge AI analysis scope')).toHaveValue('project')
    expect(screen.getByRole('button', { name: 'Summarize project' })).toBeDisabled()
    expect(screen.getByText(/selected task records, General messages/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Summarize project' }))
    expect(await screen.findByText('QA pending')).toBeInTheDocument()
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ variables: { organizationId: 'org', projectId: 'project', mode: 'SUMMARIZE', question: null, privacyAcknowledged: true } }))
    expect(screen.getByRole('link', { name: /Announcement · Release/ })).toHaveAttribute('href', '/discussions?organizationId=org&projectId=project&view=announcements&announcementId=notice')
  })
  it('keeps task analysis available and clears acknowledgement when changing scope', async () => {
    show('task')
    expect(screen.getByLabelText('Forge AI analysis scope')).toHaveValue('task')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByRole('button', { name: 'Summarize thread' })).toBeEnabled()
    fireEvent.change(screen.getByLabelText('Forge AI analysis scope'), { target: { value: 'project' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Summarize project' })).toBeDisabled())
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('tab', { name: /Activity/ })).toBeDisabled()
    expect(mutate).not.toHaveBeenCalled()
  })
})
