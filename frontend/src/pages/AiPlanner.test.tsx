import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import type { MockedResponse } from '@apollo/client/testing'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import AiPlanner from './AiPlanner'
import {
  ORGANIZATION_MEMBERS,
  ORGANIZATION_PROJECTS,
  TASK_PROJECT_MEMBERS,
} from './tasks.graphql'
import {
  LIST_DRAFTS,
  LIST_JOBS,
} from '../features/ai-planner/ai-planner.graphql'

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'user-1' },
  }),
}))

vi.mock('../features/ai-planner/feature', () => ({
  AI_PLANNER_ENABLED: true,
}))

import type { AiPlanningDraft } from '../features/ai-planner/types'

type Role = 'ADMIN' | 'MANAGER' | 'EMPLOYEE'

function planFixture(
  id: string,
  title: string,
  status: 'DRAFT' | 'APPROVED',
): AiPlanningDraft & { __typename: string } {
  return {
    __typename: 'AiPlanningDraftView',
    id,
    organizationId: 'org-1',
    projectId: 'project-1',
    createdById: 'user-1',
    status,
    requirements: title,
    currentVersion: 2,
    document: JSON.stringify({
      schemaVersion: 1,
      tasks: [{
        ref: 'task-1',
        title,
        description: null,
        priority: 'HIGH',
        dueDate: null,
        checklist: [],
        subtasks: [],
      }],
      dependencies: [],
    }),
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    approvedAt: status === 'APPROVED'
      ? '2026-12-05T00:00:00.000Z'
      : null,
  }
}

function show(
  role: Role,
  projectStatus = 'ACTIVE',
  assigned = true,
  projectOrganization = 'org-1',
  drafts: AiPlanningDraft[] = [],
) {
  const mocks: MockedResponse[] = [
    {
      request: {
        query: ORGANIZATION_MEMBERS,
        variables: { organizationId: 'org-1' },
      },
      result: {
        data: {
          organizationMembers: [{
            id: 'member-1',
            role,
            user: {
              id: 'user-1',
              name: 'Test User',
              email: 'user@example.test',
            },
          }],
        },
      },
    },
    {
      request: {
        query: ORGANIZATION_PROJECTS,
        variables: {
          organizationId: 'org-1',
          includeArchived: false,
        },
      },
      result: {
        data: {
          projects: [{
            id: 'project-1',
            organizationId: projectOrganization,
            name: 'Demo Project',
            status: projectStatus,
          }],
        },
      },
    },
    {
      request: {
        query: TASK_PROJECT_MEMBERS,
        variables: {
          organizationId: 'org-1',
          projectId: 'project-1',
        },
      },
      result: {
        data: {
          projectMembers: assigned
            ? [{ userId: 'user-1' }]
            : [],
        },
      },
    },
    {
      request: {
        query: LIST_DRAFTS,
        variables: {
          input: {
            organizationId: 'org-1',
            projectId: 'project-1',
            first: 20,
          },
        },
      },
      result: {
        data: { aiPlanningDrafts: drafts },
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
  ]

  return render(
    <MockedProvider mocks={mocks}>
      <MemoryRouter
        initialEntries={[
          '/projects/org-1/project-1/ai-planner',
        ]}
      >
        <Routes>
          <Route
            path="/projects/:organizationId/:projectId/ai-planner"
            element={<AiPlanner />}
          />
        </Routes>
      </MemoryRouter>
    </MockedProvider>,
  )
}

describe('AI Planner access control', () => {
  it('allows an admin to access an active project', async () => {
    show('ADMIN')

    expect(await screen.findByRole('heading', {
      name: 'Plan with AI',
    })).toBeInTheDocument()

    expect(await screen.findByText(
      'No drafts yet. Create your first planning draft above.',
    )).toBeInTheDocument()
  })

  it('allows an assigned manager', async () => {
    show('MANAGER')

    expect(await screen.findByRole('heading', {
      name: 'Plan with AI',
    })).toBeInTheDocument()
  })

  it('rejects an unassigned manager', async () => {
    show('MANAGER', 'ACTIVE', false)

    expect(await screen.findByRole('heading', {
      name: 'Planner unavailable',
    })).toBeInTheDocument()

    expect(screen.queryByLabelText(
      'What do you want to build?',
    )).not.toBeInTheDocument()
  })

  it('rejects employees accessing the direct URL', async () => {
    show('EMPLOYEE')

    expect(await screen.findByRole('heading', {
      name: 'Planner unavailable',
    })).toBeInTheDocument()
  })

  it('rejects archived projects', async () => {
    show('ADMIN', 'ARCHIVED')

    expect(await screen.findByRole('heading', {
      name: 'Planner unavailable',
    })).toBeInTheDocument()
  })

  it('rejects a project belonging to another organization', async () => {
    show('ADMIN', 'ACTIVE', true, 'org-2')

    expect(await screen.findByRole('heading', {
      name: 'Planner unavailable',
    })).toBeInTheDocument()
  })
})


describe('AI Planner workspace behavior', () => {
  it('separates active drafts from approved plans', async () => {
    show('ADMIN', 'ACTIVE', true, 'org-1', [
      planFixture('draft-1', 'Active project plan', 'DRAFT'),
      planFixture('draft-2', 'Approved project plan', 'APPROVED'),
    ])

    const activeTab = await screen.findByRole('button', {
      name: 'Active Drafts (1)',
    })

    expect(activeTab).toHaveAttribute('aria-pressed', 'true')

    const sidebar = screen.getByRole('complementary', {
      name: 'Select planning draft',
    })

    expect(within(sidebar).getByRole('button', {
      name: /Active project plan/,
    })).toBeVisible()

    expect(within(sidebar).queryByRole('button', {
      name: /Approved project plan/,
    })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', {
      name: 'Approved Plans (1)',
    }))

    expect(within(sidebar).getByRole('button', {
      name: /Approved project plan/,
    })).toBeVisible()

    expect(screen.getByText('Approved plans are read-only.')).toBeVisible()
  })

  it('preserves unsaved edits when switching between drafts', async () => {
    show('ADMIN', 'ACTIVE', true, 'org-1', [
      planFixture('draft-1', 'First plan', 'DRAFT'),
      planFixture('draft-2', 'Second plan', 'DRAFT'),
    ])

    await screen.findByRole('button', {
      name: 'Active Drafts (2)',
    })

    const firstInput = screen.getByDisplayValue('First plan')

    fireEvent.change(firstInput, {
      target: { value: 'Unsaved first plan' },
    })

    const sidebar = screen.getByRole('complementary', {
      name: 'Select planning draft',
    })

    fireEvent.click(within(sidebar).getByRole('button', {
      name: /Second plan/,
    }))

    expect(screen.getByDisplayValue('Second plan')).toBeVisible()
    expect(firstInput).not.toBeVisible()

    fireEvent.click(within(sidebar).getByRole('button', {
      name: /First plan/,
    }))

    expect(screen.getByDisplayValue('Unsaved first plan')).toBeVisible()
  })

  it('preserves requirements when collapsing the creation form', async () => {
    show('ADMIN', 'ACTIVE', true, 'org-1', [
      planFixture('draft-1', 'Existing plan', 'DRAFT'),
    ])

    fireEvent.click(await screen.findByRole('button', {
      name: '+ New plan',
    }))

    const input = screen.getByLabelText('What do you want to build?')

    fireEvent.change(input, {
      target: { value: 'Organize a research conference' },
    })

    fireEvent.click(screen.getByRole('button', {
      name: 'Hide form',
    }))

    expect(input).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', {
      name: '+ New plan',
    }))

    expect(input).toBeVisible()
    expect(input).toHaveValue('Organize a research conference')
  })
})
