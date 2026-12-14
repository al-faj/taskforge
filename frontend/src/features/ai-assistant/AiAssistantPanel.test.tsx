import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

import AiAssistantPanel from './AiAssistantPanel'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
  refetch: vi.fn(),
  status: {
    enabled: true,
    canManageConsent: true,
    canIndex: true,
  },
}))

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({
    query: mocks.query,
    mutate: mocks.mutate,
  }),
  useQuery: () => ({
    data: { aiAssistantStatus: mocks.status },
    loading: false,
    error: undefined,
    refetch: mocks.refetch,
  }),
}))

vi.mock('../../lib/auth-tokens', () => ({
  getSessionVersion: () => 1,
}))

function mount() {
  return render(
    <AiAssistantPanel
      organizationId="org-1"
      projectId="project-1"
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()

  mocks.status.enabled = true
  mocks.status.canManageConsent = true
  mocks.status.canIndex = true
})

describe('AI assistant frontend privacy', () => {
  it('requires acknowledgement before asking', () => {
    mount()

    fireEvent.change(
      screen.getByLabelText('Your project question'),
      { target: { value: 'What is overdue?' } },
    )

    const button = screen.getByRole('button', {
      name: 'Ask AI Assistant',
    }) as HTMLButtonElement

    expect(button.disabled).toBe(true)
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('blocks project activation without explicit consent', () => {
    mocks.status.enabled = false

    mount()

    const button = screen.getByRole('button', {
      name: 'Enable AI Assistant',
    }) as HTMLButtonElement

    expect(button.disabled).toBe(true)
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('hides administrative controls from employees', () => {
    mocks.status.canManageConsent = false
    mocks.status.canIndex = false

    mount()

    expect(screen.queryByText('Project knowledge')).toBeNull()

    expect(screen.queryByRole('button', {
      name: 'Disable AI Assistant and delete embeddings',
    })).toBeNull()
  })

  it('renders an authorized answer as plain text', async () => {
    mocks.mutate.mockResolvedValueOnce({
      data: {
        askAiAssistant: {
          answer: '<script>untrusted text</script>',
          citedTaskIds: ['task-1'],
          insufficientContext: false,
          retrievedChunks: 1,
          staleCandidates: 0,
          metrics: {
            total: 2,
            todo: 1,
            inProgress: 0,
            inReview: 0,
            completed: 1,
            overdue: 1,
            blocked: 0,
            completionPercentage: 50,
          },
        },
      },
    })

    mount()

    fireEvent.click(screen.getByRole('checkbox'))

    fireEvent.change(
      screen.getByLabelText('Your project question'),
      { target: { value: 'What is overdue?' } },
    )

    fireEvent.click(screen.getByRole('button', {
      name: 'Ask AI Assistant',
    }))

    expect(await screen.findByText(
      '<script>untrusted text</script>',
    )).toBeTruthy()

    expect(screen.getByText('Verified task statistics')).toBeTruthy()

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        fetchPolicy: 'no-cache',
        variables: {
          organizationId: 'org-1',
          projectId: 'project-1',
          question: 'What is overdue?',
          privacyAcknowledged: true,
        },
      }),
    )
  })
})
