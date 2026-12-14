import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

import WorkflowPanel from './WorkflowPanel'

import {
  WORKFLOW_RULES,
  WORKFLOW_HISTORY,
  CREATE_WORKFLOW_RULE,
  TOGGLE_WORKFLOW_RULE,
  type WorkflowRule,
} from './workflow.graphql'

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  refetch: vi.fn(),
  query: vi.fn(),
  rules: [] as WorkflowRule[],
  denied: false,
  session: 1,
}))

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({
    mutate: mocks.mutate,
  }),
  useQuery: (
    document: unknown,
    options: { variables: { after?: string | null } },
  ) => {
    mocks.query(document, options)

    if (document === WORKFLOW_RULES) {
      return {
        data: { workflowRules: mocks.rules },
        loading: false,
        error: mocks.denied ? new Error('Forbidden') : undefined,
        refetch: mocks.refetch,
      }
    }

    return {
      data: {
        workflowExecutions: {
          items: [],
          hasMore: !options.variables.after,
          nextCursor: options.variables.after ? null : 'next-page',
        },
      },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    }
  },
}))

vi.mock('../../lib/auth-tokens', () => ({
  getSessionVersion: () => mocks.session,
}))

const rule: WorkflowRule = {
  id: 'rule-1',
  trigger: 'TASK_OVERDUE',
  action: 'NOTIFY_PROJECT_MANAGERS',
  enabled: false,
  effectiveAt: '2026-01-01T00:00:00Z',
}

function mount() {
  return render(
    <WorkflowPanel
      organizationId="org-1"
      projectId="project-1"
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rules = []
  mocks.denied = false
  mocks.session = 1
  mocks.refetch.mockResolvedValue({})
})

describe('Workflow automation interface', () => {
  it('renders exactly five approved automation templates', () => {
    mount()

    expect(screen.getAllByText('Create rule')).toHaveLength(5)
  })

  it('creates an allowlisted rule in the selected project', async () => {
    mocks.mutate.mockResolvedValueOnce({
      data: { createWorkflowRule: rule },
    })

    mount()

    fireEvent.click(screen.getByRole('button', {
      name: 'Create Task becomes overdue',
    }))

    await waitFor(() => {
      expect(mocks.refetch).toHaveBeenCalled()
    })

    expect(mocks.mutate).toHaveBeenCalledWith({
      mutation: CREATE_WORKFLOW_RULE,
      variables: {
        organizationId: 'org-1',
        projectId: 'project-1',
        trigger: 'TASK_OVERDUE',
        action: 'NOTIFY_PROJECT_MANAGERS',
      },
      fetchPolicy: 'no-cache',
    })
  })

  it.each([false, true])(
    'toggles a rule with enabled=%s',
    async enabled => {
      mocks.rules = [{ ...rule, enabled }]

      mocks.mutate.mockResolvedValueOnce({
        data: {
          setWorkflowRuleEnabled: {
            ...rule,
            enabled: !enabled,
          },
        },
      })

      mount()

      fireEvent.click(screen.getByRole('button', {
        name: `${enabled ? 'Disable' : 'Enable'} Task becomes overdue`,
      }))

      await waitFor(() => {
        expect(mocks.refetch).toHaveBeenCalled()
      })

      expect(mocks.mutate).toHaveBeenCalledWith({
        mutation: TOGGLE_WORKFLOW_RULE,
        variables: {
          organizationId: 'org-1',
          projectId: 'project-1',
          ruleId: rule.id,
          enabled: !enabled,
        },
        fetchPolicy: 'no-cache',
      })
    },
  )

  it('hides rules and history when project access is denied', () => {
    mocks.denied = true
    mocks.rules = [rule]

    mount()

    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Automation rules')).toBeNull()
    expect(screen.queryByText('Execution history')).toBeNull()
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('loads history using the server cursor and project scope', () => {
    mount()

    fireEvent.click(screen.getByRole('button', {
      name: 'Older executions',
    }))

    expect(mocks.query).toHaveBeenCalledWith(
      WORKFLOW_HISTORY,
      expect.objectContaining({
        variables: {
          organizationId: 'org-1',
          projectId: 'project-1',
          after: 'next-page',
        },
        fetchPolicy: 'no-cache',
      }),
    )

    expect(screen.getByText('Latest executions')).toBeTruthy()
  })

  it('blocks repeated mutations while a request is pending', async () => {
    let complete!: (value: unknown) => void

    mocks.mutate.mockReturnValueOnce(
      new Promise(resolve => { complete = resolve }),
    )

    mount()

    const create = screen.getByRole('button', {
      name: 'Create Task becomes overdue',
    }) as HTMLButtonElement

    fireEvent.click(create)
    fireEvent.click(create)

    expect(create.disabled).toBe(true)
    expect(mocks.mutate).toHaveBeenCalledTimes(1)

    complete({
      data: { createWorkflowRule: rule },
    })

    await waitFor(() => {
      expect(create.disabled).toBe(false)
    })
  })
})
