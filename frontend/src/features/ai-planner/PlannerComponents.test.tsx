import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import PlannerEditor from './PlannerEditor'
import PlannerGeneration from './PlannerGeneration'
import PlannerApproval from './PlannerApproval'
import {
  REQUEST_JOB,
  CANCEL_JOB,
  UPDATE_DRAFT,
  GET_DRAFT,
  LIST_JOBS,
  APPROVE_DRAFT,
} from './ai-planner.graphql'

import type {
  AiPlanningDraft,
  AiPlanningJob,
  PlannerDocument,
} from './types'

const document: PlannerDocument = {
  schemaVersion: 1,
  tasks: [
    {
      ref: 'backend',
      title: 'Build backend API',
      description: 'Implement endpoints',
      priority: 'HIGH',
      dueDate: null,
      checklist: [{ content: 'Write tests' }],
      subtasks: [],
    },
  ],
  dependencies: [],
}

function draft(
  changes: Partial<AiPlanningDraft> = {},
): AiPlanningDraft & { __typename: string } {
  return {
    __typename: 'AiPlanningDraftView',
    id: 'draft-1',
    organizationId: 'org-1',
    projectId: 'project-1',
    createdById: 'user-1',
    status: 'DRAFT',
    requirements: 'Build a web application',
    currentVersion: 2,
    document: JSON.stringify(document),
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    approvedAt: null,
    ...changes,
  }
}

function job(
  changes: Partial<AiPlanningJob> = {},
): AiPlanningJob & { __typename: string } {
  return {
    __typename: 'AiPlanningJobView',
    id: 'job-1',
    organizationId: 'org-1',
    projectId: 'project-1',
    draftId: 'draft-1',
    requestedById: 'user-1',
    action: 'GENERATE',
    status: 'RUNNING',
    reservationStatus: 'RESERVED',
    baseVersion: 1,
    resultVersion: null,
    errorCode: null,
    cancelRequestedAt: null,
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    ...changes,
  }
}

const refresh = async () => undefined

function showEditor(value = draft()) {
  return render(
    <MockedProvider>
      <PlannerEditor
        draft={value}
        onDraftChanged={refresh}
      />
    </MockedProvider>,
  )
}

function showGeneration(
  jobs: AiPlanningJob[] = [],
  value = draft({
      currentVersion: 1,
      document: JSON.stringify({
        schemaVersion: 1,
        tasks: [],
        dependencies: [],
      }),
    }),
  jobsError = false,
) {
  return render(
    <MockedProvider>
      <PlannerGeneration
        draft={value}
        projectJobs={jobs}
        loading={false}
        jobsError={jobsError}
        onDraftChanged={refresh}
        refetch={refresh}
      />
    </MockedProvider>,
  )
}

function showApproval(disabled = false, taskCount = 1) {
  return render(
    <MockedProvider>
      <PlannerApproval
        draft={draft()}
        disabled={disabled}
        taskCount={taskCount}
        onApprovalLock={vi.fn()}
        onDraftChanged={refresh}
      />
    </MockedProvider>,
  )
}

describe('Planner editor', () => {
  it('renders the saved task and checklist', () => {
    showEditor()

    expect(
      screen.getByDisplayValue('Build backend API'),
    ).toBeInTheDocument()

    expect(
      screen.getByDisplayValue('Write tests'),
    ).toBeInTheDocument()
  })

  it('disables saving an unchanged plan', () => {
    showEditor()

    expect(
      screen.getByRole('button', { name: 'Save plan changes' }),
    ).toBeDisabled()
  })

  it('marks edited plans as unsaved', () => {
    showEditor()

    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Updated backend API' },
    })

    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: 'Save plan changes' }),
    ).toBeEnabled()
  })

  it('blocks approval while unsaved changes exist', () => {
    showEditor()

    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Updated task' },
    })

    expect(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    ).toBeDisabled()

    expect(screen.getByRole('checkbox')).toBeDisabled()
  })

  it('rejects saving an invalid blank title', () => {
    showEditor()

    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: '' },
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Save plan changes' }),
    )

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Every task needs a valid title',
    )
  })

  it('adds a new root task', () => {
    showEditor()

    fireEvent.click(
      screen.getByRole('button', { name: '+ Add task' }),
    )

    expect(screen.getAllByLabelText('Title')).toHaveLength(2)
  })

  it('adds a subtask', () => {
    showEditor()

    fireEvent.click(
      screen.getByRole('button', { name: '+ Add subtask' }),
    )

    expect(screen.getByText('Subtask 1')).toBeInTheDocument()
  })

  it('makes approved plans read-only', () => {
    showEditor(draft({ status: 'APPROVED' }))

    expect(screen.getByLabelText('Title')).toBeDisabled()

    expect(
      screen.queryByRole('button', { name: 'Save plan changes' }),
    ).not.toBeInTheDocument()

    expect(
      screen.getByText('Approved plans are read-only.'),
    ).toBeInTheDocument()
  })

  it('fails safely when the saved document is malformed', () => {
    showEditor(draft({ document: 'invalid JSON' }))

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The saved plan could not be loaded safely.',
    )
  })
})

describe('Planner generation', () => {
  it('enables initial generation for a new draft', () => {
    showGeneration()

    expect(screen.getByRole('button', {
      name: 'Generate AI plan',
    })).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox'))


    expect(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    ).toBeEnabled()
  })

  it('blocks generation while a job is running', () => {
    showGeneration([job()])

    expect(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    ).toBeDisabled()

    expect(
      screen.getByText('Generating your plan'),
    ).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: 'Cancel generation' }),
    ).toBeEnabled()
  })

  it('blocks duplicate cancellation requests', () => {
    showGeneration([
      job({ cancelRequestedAt: '2026-12-05T00:00:01.000Z' }),
    ])

    expect(
      screen.getByRole('button', { name: 'Cancel generation' }),
    ).toBeDisabled()
  })

  it('blocks generation when another project draft has an active job', () => {
    showGeneration([job({ draftId: 'other-draft' })])

    expect(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    ).toBeDisabled()
  })

  it('allows retry after a failed generation', () => {
    showGeneration([job({ status: 'FAILED' })])

    expect(screen.getByRole('button', {
      name: 'Generate AI plan',
    })).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox'))


    expect(screen.getByText('Generation failed')).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    ).toBeEnabled()
  })

  it('does not overwrite an existing generated version', () => {
    showGeneration([], draft())

    expect(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    ).toBeDisabled()
  })

  it('fails closed when job status is unavailable', () => {
    showGeneration([], draft({
      currentVersion: 1,
      document: JSON.stringify({
        schemaVersion: 1,
        tasks: [],
        dependencies: [],
      }),
    }), true)

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not verify generation status.',
    )

    expect(
      screen.queryByRole('button', { name: 'Generate AI plan' }),
    ).not.toBeInTheDocument()
  })
})

describe('Human approval', () => {
  it('requires explicit human confirmation', () => {
    showApproval()

    expect(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    ).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox'))

    expect(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    ).toBeEnabled()
  })

  it('blocks approval of an empty plan', () => {
    showApproval(false, 0)

    expect(screen.getByRole('checkbox')).toBeDisabled()

    expect(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    ).toBeDisabled()
  })

  it('blocks approval when the editor is locked', () => {
    showApproval(true)

    expect(screen.getByRole('checkbox')).toBeDisabled()

    expect(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    ).toBeDisabled()
  })
})

describe('Planner mutation flows', () => {
  it('submits a version-bound generation request with an idempotency key', async () => {
    const value = draft({
      currentVersion: 1,
      document: JSON.stringify({
        schemaVersion: 1,
        tasks: [],
        dependencies: [],
      }),
    })
    const refetch = vi.fn(async () => undefined)

    const match = vi.fn((variables) => {
      const input = variables.input

      return (
        input.organizationId === 'org-1' &&
        input.draftId === 'draft-1' &&
        input.expectedVersion === 1 &&
        input.action === 'GENERATE' &&
        input.privacyAcknowledged === true &&
        typeof input.idempotencyKey === 'string' &&
        input.idempotencyKey.length > 0
      )
    })

    render(
      <MockedProvider mocks={[{
        request: {
          query: REQUEST_JOB,
          variables: match,
        },
        result: {
          data: {
            requestAiPlanningJob: job({ status: 'PENDING' }),
          },
        },
      }]}>
        <PlannerGeneration
          draft={value}
          projectJobs={[]}
          loading={false}
          jobsError={false}
          refetch={refetch}
          onDraftChanged={refresh}
        />
      </MockedProvider>,
    )

    fireEvent.click(screen.getByRole('checkbox'))

    fireEvent.click(
      screen.getByRole('button', { name: 'Generate AI plan' }),
    )

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))

    expect(match).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cancels the correct active job and refreshes its status', async () => {
    const refetch = vi.fn(async () => undefined)

    render(
      <MockedProvider mocks={[{
        request: {
          query: CANCEL_JOB,
          variables: {
            organizationId: 'org-1',
            jobId: 'job-1',
          },
        },
        result: {
          data: {
            cancelAiPlanningJob: job({ status: 'CANCELLED' }),
          },
        },
      }]}>
        <PlannerGeneration
          draft={draft({
      currentVersion: 1,
      document: JSON.stringify({
        schemaVersion: 1,
        tasks: [],
        dependencies: [],
      }),
    })}
          projectJobs={[job()]}
          loading={false}
          jobsError={false}
          refetch={refetch}
          onDraftChanged={refresh}
        />
      </MockedProvider>,
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel generation' }),
    )

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('saves edited content using the expected draft version', async () => {
    const onDraftChanged = vi.fn(async () => undefined)
    const updated = structuredClone(document)

    updated.tasks[0].title = 'Updated backend API'

    render(
      <MockedProvider mocks={[{
        request: {
          query: UPDATE_DRAFT,
          variables: {
            input: {
              organizationId: 'org-1',
              draftId: 'draft-1',
              expectedVersion: 2,
              document: JSON.stringify(updated),
            },
          },
        },
        result: {
          data: {
            updateAiPlanningDraft: draft({
              currentVersion: 3,
              document: JSON.stringify(updated),
            }),
          },
        },
      }]}>
        <PlannerEditor
          draft={draft()}
          onDraftChanged={onDraftChanged}
        />
      </MockedProvider>,
    )

    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Updated backend API' },
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Save plan changes' }),
    )

    expect(
      await screen.findByText('Saved version 3.'),
    ).toBeInTheDocument()

    expect(onDraftChanged).toHaveBeenCalledTimes(1)
  })

  it('approves only the explicitly confirmed saved version', async () => {
    const value = draft()
    const onDraftChanged = vi.fn(async () => undefined)
    const onApprovalLock = vi.fn()

    const match = vi.fn((variables) => {
      const input = variables.input

      return (
        input.organizationId === 'org-1' &&
        input.draftId === 'draft-1' &&
        input.expectedVersion === 2 &&
        typeof input.idempotencyKey === 'string' &&
        input.idempotencyKey.length > 0
      )
    })

    render(
      <MockedProvider mocks={[
        {
          request: {
            query: GET_DRAFT,
            variables: {
              organizationId: 'org-1',
              draftId: 'draft-1',
            },
          },
          result: {
            data: { aiPlanningDraft: value },
          },
        },
        {
          request: {
            query: LIST_JOBS,
            variables: {
              input: {
                organizationId: 'org-1',
                projectId: 'project-1',
                first: 100,
              },
            },
          },
          result: {
            data: { aiPlanningJobs: [] },
          },
        },
        {
          request: {
            query: APPROVE_DRAFT,
            variables: match,
          },
          result: {
            data: {
              approveAiPlanningDraft: {
                __typename: 'AiDraftApproval',
                draftId: 'draft-1',
                taskIds: ['task-1'],
                alreadyApproved: false,
              },
            },
          },
        },
      ]}>
        <PlannerApproval
          draft={value}
          disabled={false}
          taskCount={1}
          onApprovalLock={onApprovalLock}
          onDraftChanged={onDraftChanged}
        />
      </MockedProvider>,
    )

    fireEvent.click(screen.getByRole('checkbox'))

    fireEvent.click(
      screen.getByRole('button', { name: 'Approve and create tasks' }),
    )

    expect(
      await screen.findByText('Plan approved'),
    ).toBeInTheDocument()

    expect(match).toHaveBeenCalled()
    expect(onApprovalLock).toHaveBeenCalledWith(true)
    expect(onDraftChanged).toHaveBeenCalledTimes(1)
  })
})


describe('Planner collapsible task cards', () => {
  it('preserves local edits when collapsing and expanding a task', () => {
    showEditor()

    const input = screen.getByLabelText('Title')

    fireEvent.change(input, {
      target: { value: 'Updated task title' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Collapse all',
    }))

    expect(input).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', {
      name: 'Expand all',
    }))

    expect(input).toBeVisible()
    expect(input).toHaveValue('Updated task title')
    expect(screen.getByRole('button', {
      name: 'Save plan changes',
    })).toBeEnabled()
  })

  it('preserves subtask content across expand and collapse actions', () => {
    showEditor()

    fireEvent.click(screen.getByRole('button', {
      name: '+ Add subtask',
    }))

    const inputs = screen.getAllByLabelText('Title')
    const subtaskInput = inputs[1]

    fireEvent.change(subtaskInput, {
      target: { value: 'Implement validation' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Collapse all',
    }))

    expect(subtaskInput).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', {
      name: 'Expand all',
    }))

    expect(subtaskInput).toBeVisible()
    expect(subtaskInput).toHaveValue('Implement validation')
  })
})

describe('AI refinement controls', () => {
  it.each([
    ['GENERATE', 'Generate AI plan'],
    ['ADD', 'Submit AI refinement'],
    ['IMPROVE', 'Submit AI refinement'],
    ['REGENERATE', 'Submit AI refinement'],
  ])('keeps %s submission disabled until privacy is acknowledged', (
    action,
    submitLabel,
  ) => {
    const value = action === 'GENERATE'
      ? draft({
          currentVersion: 1,
          document: JSON.stringify({
            schemaVersion: 1,
            tasks: [],
            dependencies: [],
          }),
        })
      : draft()

    showGeneration([], value)

    if (action !== 'GENERATE') {
      const actionLabels = {
        ADD: 'Add tasks',
        IMPROVE: 'Improve plan',
        REGENERATE: 'Regenerate plan',
      } as const

      fireEvent.click(screen.getByRole('button', {
        name: actionLabels[action as keyof typeof actionLabels],
      }))

      fireEvent.change(screen.getByLabelText('Custom instructions'), {
        target: { value: 'Refine project activities' },
      })
    }

    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('button', { name: submitLabel })).toBeDisabled()
  })

  it('disables initial generation for an existing plan', () => {
    showGeneration([], draft())

    expect(screen.getByRole('button', {
      name: 'Generate AI plan',
    })).toBeDisabled()

    expect(screen.getByRole('button', {
      name: 'Submit AI refinement',
    })).toBeDisabled()
  })

  it('requires instructions and privacy acknowledgement', () => {
    showGeneration([], draft())

    const submit = screen.getByRole('button', {
      name: 'Submit AI refinement',
    })

    expect(submit).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Custom instructions'), {
      target: { value: 'Add deployment activities' },
    })

    expect(submit).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox'))

    expect(submit).toBeEnabled()
  })

  it('requires renewed confirmation when changing actions', () => {
    showGeneration([], draft())

    fireEvent.change(screen.getByLabelText('Custom instructions'), {
      target: { value: 'Improve deployment activities' },
    })

    fireEvent.click(screen.getByRole('checkbox'))

    fireEvent.click(screen.getByRole('button', {
      name: 'Improve plan',
    }))

    expect(screen.getByRole('checkbox')).not.toBeChecked()

    expect(screen.getByRole('button', {
      name: 'Submit AI refinement',
    })).toBeDisabled()
  })

  it('blocks refinement when the editor contains unsaved changes', () => {
    render(
      <MockedProvider>
        <PlannerGeneration
          draft={draft()}
          projectJobs={[]}
          loading={false}
          jobsError={false}
          editorBlocked={true}
          refetch={refresh}
          onDraftChanged={refresh}
        />
      </MockedProvider>,
    )

    expect(screen.getByLabelText('Custom instructions')).toBeDisabled()

    expect(screen.getByRole('button', {
      name: 'Submit AI refinement',
    })).toBeDisabled()

    expect(screen.getByText(
      'Save or discard your changes before refining the plan.',
    )).toBeVisible()
  })

  it.each([
    ['ADD', 'Add tasks'],
    ['IMPROVE', 'Improve plan'],
    ['REGENERATE', 'Regenerate plan'],
  ])('submits a version-bound %s request', async (action, label) => {
    const refetch = vi.fn(async () => undefined)

    const match = vi.fn((variables) => {
      const input = variables.input

      return (
        input.organizationId === 'org-1' &&
        input.draftId === 'draft-1' &&
        input.expectedVersion === 2 &&
        input.action === action &&
        input.instruction === 'Refine project activities' &&
        input.privacyAcknowledged === true &&
        typeof input.idempotencyKey === 'string' &&
        input.idempotencyKey.length > 0
      )
    })

    render(
      <MockedProvider mocks={[{
        request: {
          query: REQUEST_JOB,
          variables: match,
        },
        result: {
          data: {
            requestAiPlanningJob: job({
              action,
              baseVersion: 2,
              status: 'PENDING',
            }),
          },
        },
      }]}>
        <PlannerGeneration
          draft={draft()}
          projectJobs={[]}
          loading={false}
          jobsError={false}
          refetch={refetch}
          onDraftChanged={refresh}
        />
      </MockedProvider>,
    )

    fireEvent.click(screen.getByRole('button', {
      name: label,
    }))

    fireEvent.change(screen.getByLabelText('Custom instructions'), {
      target: { value: 'Refine project activities' },
    })

    fireEvent.click(screen.getByRole('checkbox'))

    fireEvent.click(screen.getByRole('button', {
      name: 'Submit AI refinement',
    }))

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))

    expect(match).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('Version-bound AI privacy confirmation', () => {
  it('invalidates confirmation when the saved version changes', () => {
    const view = (version: number) => (
      <MockedProvider>
        <PlannerGeneration
          draft={draft({ currentVersion: version })}
          projectJobs={[]}
          loading={false}
          jobsError={false}
          refetch={refresh}
          onDraftChanged={refresh}
        />
      </MockedProvider>
    )

    const { rerender } = render(view(2))

    fireEvent.change(screen.getByLabelText('Custom instructions'), {
      target: { value: 'Improve project activities' },
    })

    fireEvent.click(screen.getByRole('checkbox'))

    expect(screen.getByRole('button', {
      name: 'Submit AI refinement',
    })).toBeEnabled()

    rerender(view(3))

    expect(screen.getByRole('checkbox')).not.toBeChecked()

    expect(screen.getByRole('button', {
      name: 'Submit AI refinement',
    })).toBeDisabled()
  })
})
