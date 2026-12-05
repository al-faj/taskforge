import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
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

type Role = 'ADMIN' | 'MANAGER' | 'EMPLOYEE'

function show(
  role: Role,
  projectStatus = 'ACTIVE',
  assigned = true,
  projectOrganization = 'org-1',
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
        data: { aiPlanningDrafts: [] },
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
