
import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { SafeValidationPipe } from '../common/graphql/safe-validation.js';
import { formatGraphQLError } from '../common/graphql/format-error.js';
import { SprintsResolver } from './sprints.resolver.js';


import { SprintsService } from './sprints.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Prisma,
  PrismaClient,
  Role,
  SprintStatus,
  TaskStatus,
} from '@prisma/client';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!url)('Sprint database PostgreSQL integration', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const db = new URL(url!);

    if (
      db.protocol !== 'postgresql:' ||
      db.hostname !== '127.0.0.1' ||
      db.username !== 'rag_qa' ||
      db.pathname !== '/taskforge_rag_qa' ||
      !db.port ||
      process.env.DATABASE_URL !== url
    ) {
      throw new Error('Unsafe integration database');
    }

    prisma = new PrismaClient({ datasourceUrl: url });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function fixture() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic Sprint User',
        email: randomUUID() + '@example.invalid',
        passwordHash: 'synthetic-only',
      },
    });

    const org = await prisma.organization.create({
      data: {
        name: 'Synthetic Sprint Organization',
        slug: 'sprint-' + randomUUID(),
      },
    });

    await prisma.organizationMember.create({
      data: {
        userId: user.id,
        organizationId: org.id,
        role: Role.ADMIN,
      },
    });

    const project = await prisma.project.create({
      data: {
        name: 'Synthetic Sprint Project',
        organizationId: org.id,
        createdById: user.id,
      },
    });

    const task = await prisma.task.create({
      data: {
        title: 'Synthetic sprint task',
        organizationId: org.id,
        projectId: project.id,
        createdById: user.id,
      },
    });

    return { user, org, project, task };
  }

  async function createSprint(
    f: Awaited<ReturnType<typeof fixture>>,
    overrides: Partial<Prisma.SprintUncheckedCreateInput> = {},
  ) {
    return prisma.sprint.create({
      data: {
        organizationId: f.org.id,
        projectId: f.project.id,
        createdById: f.user.id,
        name: 'Sprint 1',
        startDate: new Date('2027-01-01T00:00:00Z'),
        endDate: new Date('2027-01-15T00:00:00Z'),
        ...overrides,
      },
    });
  }

  function assignment(
    f: Awaited<ReturnType<typeof fixture>>,
    sprintId: string,
  ) {
    return {
      sprintId,
      organizationId: f.org.id,
      projectId: f.project.id,
      taskId: f.task.id,
    };
  }


  describe('Sprint service lifecycle', () => {
    function service() {
      return new SprintsService(
        prisma as unknown as PrismaService,
      );
    }

    function scope(f: Awaited<ReturnType<typeof fixture>>) {
      return {
        organizationId: f.org.id,
        projectId: f.project.id,
      };
    }

    function details(f: Awaited<ReturnType<typeof fixture>>) {
      return {
        ...scope(f),
        name: 'Development sprint',
        goal: 'Complete backend functionality',
        startDate: new Date('2027-01-01T00:00:00Z'),
        endDate: new Date('2027-01-15T00:00:00Z'),
      };
    }

    async function member(
      f: Awaited<ReturnType<typeof fixture>>,
      role: Role,
      projectMember: boolean,
    ) {
      const user = await prisma.user.create({
        data: {
          name: 'Synthetic Sprint Member',
          email: randomUUID() + '@example.invalid',
          passwordHash: 'synthetic-only',
        },
      });

      await prisma.organizationMember.create({
        data: {
          userId: user.id,
          organizationId: f.org.id,
          role,
        },
      });

      if (projectMember) {
        await prisma.projectMember.create({
          data: {
            ...scope(f),
            userId: user.id,
          },
        });
      }

      return user;
    }


    it('invalidates an old sprint version after a successful edit', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      const input = {
        ...details(f),
        sprintId: sprint.id,
        expectedUpdatedAt: sprint.updatedAt,
      };

      const updated = await api.update(f.user.id, {
        ...input,
        name: 'First edit',
      });

      expect(updated.updatedAt.getTime())
        .toBeGreaterThan(sprint.updatedAt.getTime());

      await expect(api.update(f.user.id, {
        ...input,
        name: 'Stale edit',
      })).rejects.toThrow('Concurrent update detected');
    });

    it('verifies real sprint GraphQL HTTP operations', async () => {
      const f = await fixture();
      const other = await fixture();

      const employee = await member(f, Role.EMPLOYEE, true);
      const outsider = await member(f, Role.MANAGER, false);
      const manager = await member(f, Role.MANAGER, true);

      const module = await Test.createTestingModule({
        imports: [
          JwtModule.register({
            secret: randomUUID() + randomUUID(),
          }),
          GraphQLModule.forRoot<ApolloDriverConfig>({
            driver: ApolloDriver,
            autoSchemaFile: true,
            context: ({ req }) => ({ req }),
            formatError: (formatted, error) =>
              formatGraphQLError(formatted, error),
          }),
        ],
        providers: [
          SprintsResolver,
          JwtAuthGuard,
          { provide: PrismaService, useValue: prisma },
          { provide: SprintsService, useValue: service() },
        ],
      }).compile();

      const app = module.createNestApplication();

      app.useGlobalPipes(new SafeValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }));

      try {
        await app.listen(0, '127.0.0.1');

        const endpoint = (await app.getUrl()) + '/graphql';
        const jwt = module.get(JwtService);

        const token = (userId: string) =>
          jwt.sign({ sub: userId }, {
            algorithm: 'HS256',
            expiresIn: 60,
          });

        const adminToken = token(f.user.id);
        const managerToken = token(manager.id);
        const employeeToken = token(employee.id);

        async function request(
          query: string,
          input: object,
          accessToken?: string,
        ) {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(accessToken
                ? { authorization: 'Bearer ' + accessToken }
                : {}),
            },
            body: JSON.stringify({
              query,
              variables: { input },
            }),
          });

          return response.json();
        }

        const workspaceQuery = `
          query Workspace($input: SprintWorkspaceInput!) {
            sprintWorkspace(input: $input) {
              projectId
              canManage
              activeSprintId
              progress
              completedTasks
              totalTasks
              selectedSprint { id status baselineTaskCount }
              board { taskId title status }
              backlog { taskId title status }
            }
          }
        `;

        const createMutation = `
          mutation Create($input: SprintDetailsInput!) {
            createSprint(input: $input) {
              id name status updatedAt
            }
          }
        `;

        const updateMutation = `
          mutation Update($input: SprintUpdateInput!) {
            updateSprint(input: $input) {
              id name updatedAt
            }
          }
        `;

        const addMutation = `
          mutation Add($input: SprintTaskInput!) {
            addTaskToSprint(input: $input)
          }
        `;

        const removeMutation = `
          mutation Remove($input: SprintTaskInput!) {
            removeTaskFromSprint(input: $input)
          }
        `;

        const startMutation = `
          mutation Start($input: SprintRefInput!) {
            startSprint(input: $input) {
              id status baselineTaskCount
            }
          }
        `;

        const completeMutation = `
          mutation Complete($input: SprintRefInput!) {
            completeSprint(input: $input) {
              id status completedAt
            }
          }
        `;

        function denied(result: Awaited<ReturnType<typeof request>>) {
          expect(result.errors?.length).toBeGreaterThan(0);
          expect(result.data ?? null).toBeNull();
        }

        denied(await request(workspaceQuery, scope(f)));
        denied(await request(
          workspaceQuery, scope(f), 'invalid-token',
        ));

        denied(await request(
          workspaceQuery,
          scope(other),
          adminToken,
        ));

        denied(await request(
          workspaceQuery,
          scope(f),
          token(outsider.id),
        ));

        denied(await request(
          workspaceQuery,
          { ...scope(f), projectId: 'invalid-uuid' },
          adminToken,
        ));

        denied(await request(
          createMutation,
          details(f),
          employeeToken,
        ));

        const invalidDates = await request(
          createMutation,
          { ...details(f), endDate: new Date(0) },
          adminToken,
        );

        denied(invalidDates);

        expect(invalidDates.errors[0].message)
          .toBe('Invalid sprint date range');

        const invalidName = await request(
          createMutation,
          { ...details(f), name: 'x'.repeat(121) },
          adminToken,
        );

        denied(invalidName);

        const created = await request(
          createMutation,
          details(f),
          managerToken,
        );

        expect(created.errors).toBeUndefined();

        const sprint = created.data.createSprint;

        const ref = {
          ...scope(f),
          sprintId: sprint.id,
        };

        const updated = await request(
          updateMutation,
          {
            ...details(f),
            sprintId: sprint.id,
            expectedUpdatedAt: sprint.updatedAt,
            name: 'Updated through GraphQL',
          },
          managerToken,
        );

        expect(updated.errors).toBeUndefined();

        expect(updated.data.updateSprint.name)
          .toBe('Updated through GraphQL');

        const taskInput = { ...ref, taskId: f.task.id };

        denied(await request(
          addMutation,
          taskInput,
          employeeToken,
        ));

        denied(await request(
          addMutation,
          { ...ref, taskId: other.task.id },
          adminToken,
        ));

        const assigned = await request(
          addMutation,
          taskInput,
          managerToken,
        );

        expect(assigned.errors).toBeUndefined();
        expect(assigned.data.addTaskToSprint).toBe(true);

        const removed = await request(
          removeMutation,
          taskInput,
          managerToken,
        );

        expect(removed.errors).toBeUndefined();
        expect(removed.data.removeTaskFromSprint).toBe(true);

        expect((await request(
          addMutation,
          taskInput,
          managerToken,
        )).data.addTaskToSprint).toBe(true);

        const employeeWorkspace = await request(
          workspaceQuery,
          ref,
          employeeToken,
        );

        expect(employeeWorkspace.errors).toBeUndefined();
        expect(employeeWorkspace.data.sprintWorkspace.canManage)
          .toBe(false);

        denied(await request(
          startMutation,
          ref,
          employeeToken,
        ));

        const started = await request(
          startMutation,
          ref,
          managerToken,
        );

        expect(started.errors).toBeUndefined();
        expect(started.data.startSprint.status).toBe('ACTIVE');
        expect(started.data.startSprint.baselineTaskCount).toBe(1);

        denied(await request(
          removeMutation,
          taskInput,
          managerToken,
        ));

        await prisma.task.update({
          where: { id: f.task.id },
          data: { status: TaskStatus.DONE },
        });

        denied(await request(
          completeMutation,
          ref,
          employeeToken,
        ));

        const completed = await request(
          completeMutation,
          ref,
          adminToken,
        );

        expect(completed.errors).toBeUndefined();
        expect(completed.data.completeSprint.status)
          .toBe('COMPLETED');

        const history = await request(
          workspaceQuery,
          ref,
          employeeToken,
        );

        expect(history.errors).toBeUndefined();

        expect(history.data.sprintWorkspace).toMatchObject({
          progress: 100,
          completedTasks: 1,
          totalTasks: 1,
          activeSprintId: null,
        });

        expect(await prisma.sprintTask.count({
          where: {
            sprintId: sprint.id,
            releasedAt: null,
          },
        })).toBe(0);
      } finally {
        await app.close();
      }
    }, 30000);


    it('calculates velocity from frozen completion records', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      const ref = {
        ...scope(f),
        sprintId: sprint.id,
      };

      await api.addTask(f.user.id, {
        ...ref,
        taskId: f.task.id,
      });

      const active = await api.start(f.user.id, ref);

      await prisma.$transaction([
        prisma.task.update({
          where: { id: f.task.id },
          data: { status: TaskStatus.DONE },
        }),
        prisma.taskActivity.create({
          data: {
            taskId: f.task.id,
            organizationId: f.org.id,
            actorId: f.user.id,
            type: 'TASK_APPROVED',
            details: {
              old: TaskStatus.IN_REVIEW,
              new: TaskStatus.DONE,
            },
            createdAt: active.startedAt!,
          },
        }),
      ]);

      await api.complete(f.user.id, ref);

      const workspace = await api.workspace(f.user.id, ref);

      expect(workspace.velocity).toContainEqual(
        expect.objectContaining({
          sprintId: sprint.id,
          plannedTasks: 1,
          completedTasks: 1,
        }),
      );

      expect(workspace.burndownHistoryAvailable).toBe(true);
      expect(workspace.burndown.length).toBeGreaterThan(0);

      await prisma.task.update({
        where: { id: f.task.id },
        data: { status: TaskStatus.TODO },
      });

      const history = await api.workspace(f.user.id, ref);

      expect(history.velocity).toEqual(workspace.velocity);
      expect(history.burndown).toEqual(workspace.burndown);
    });


    it('releases deleted tasks before starting a sprint', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      const ref = {
        ...scope(f),
        sprintId: sprint.id,
      };

      await api.addTask(f.user.id, {
        ...ref,
        taskId: f.task.id,
      });

      await prisma.task.update({
        where: { id: f.task.id },
        data: { deletedAt: new Date() },
      });

      const active = await api.start(f.user.id, ref);

      expect(active.baselineTaskCount).toBe(0);

      expect(await prisma.sprintTask.count({
        where: {
          sprintId: sprint.id,
          releasedAt: null,
        },
      })).toBe(0);

      await api.complete(f.user.id, ref);

      const workspace = await api.workspace(f.user.id, ref);

      expect(workspace.board).toHaveLength(0);
      expect(workspace.backlog).toHaveLength(0);
      expect(workspace.burndownHistoryAvailable).toBe(true);
    });

    it('excludes deleted active tasks from completed velocity', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));
      const ref = { ...scope(f), sprintId: sprint.id };

      await api.addTask(f.user.id, {
        ...ref,
        taskId: f.task.id,
      });

      await api.start(f.user.id, ref);

      await prisma.task.update({
        where: { id: f.task.id },
        data: { deletedAt: new Date() },
      });

      await api.complete(f.user.id, ref);

      const workspace = await api.workspace(f.user.id, ref);

      expect(workspace.completedTasks).toBe(0);
      expect(workspace.backlog).toHaveLength(0);

      expect(workspace.velocity).toContainEqual(
        expect.objectContaining({
          sprintId: sprint.id,
          plannedTasks: 1,
          completedTasks: 0,
        }),
      );
    });

    it('creates and edits planned sprints', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      const updated = await api.update(f.user.id, {
        ...details(f),
        sprintId: sprint.id,
        expectedUpdatedAt: sprint.updatedAt,
        name: 'Updated sprint',
      });

      expect(updated.name).toBe('Updated sprint');
      expect(updated.status).toBe(SprintStatus.PLANNED);
    });

    it('rejects stale sprint edits', async () => {
      const f = await fixture();
      const api = service();
      const sprint = await api.create(f.user.id, details(f));

      await expect(api.update(f.user.id, {
        ...details(f),
        sprintId: sprint.id,
        expectedUpdatedAt: new Date(0),
      })).rejects.toThrow('Concurrent update detected');
    });

    it('moves tasks between backlog and planned sprint', async () => {
      const f = await fixture();
      const api = service();
      const sprint = await api.create(f.user.id, details(f));

      const input = {
        ...scope(f),
        sprintId: sprint.id,
        taskId: f.task.id,
      };

      await api.addTask(f.user.id, input);

      let workspace = await api.workspace(f.user.id, input);

      expect(workspace.board.map(row => row.taskId))
        .toContain(f.task.id);

      expect(workspace.backlog.map(row => row.taskId))
        .not.toContain(f.task.id);

      await api.removeTask(f.user.id, input);

      workspace = await api.workspace(f.user.id, input);

      expect(workspace.board).toHaveLength(0);
      expect(workspace.backlog.map(row => row.taskId))
        .toContain(f.task.id);
    });

    it('starts and completes a sprint with automatic unfinished-task rollover', async () => {
      const f = await fixture();
      const api = service();

      const secondTask = await prisma.task.create({
        data: {
          ...scope(f),
          createdById: f.user.id,
          title: 'Unfinished task',
        },
      });

      const sprint = await api.create(f.user.id, details(f));
      const ref = { ...scope(f), sprintId: sprint.id };

      for (const taskId of [f.task.id, secondTask.id]) {
        await api.addTask(f.user.id, { ...ref, taskId });
      }

      const active = await api.start(f.user.id, ref);

      expect(active.status).toBe(SprintStatus.ACTIVE);
      expect(active.baselineTaskCount).toBe(2);

      await prisma.task.update({
        where: { id: f.task.id },
        data: { status: TaskStatus.DONE },
      });

      const completed = await api.complete(f.user.id, ref);

      expect(completed.status).toBe(SprintStatus.COMPLETED);

      const workspace = await api.workspace(f.user.id, ref);

      expect(workspace.completedTasks).toBe(1);
      expect(workspace.totalTasks).toBe(2);
      expect(workspace.progress).toBe(50);

      expect(workspace.backlog.map(row => row.taskId))
        .toContain(secondTask.id);

      expect(workspace.backlog.map(row => row.taskId))
        .not.toContain(f.task.id);

      expect(await prisma.sprintTask.count({
        where: {
          sprintId: sprint.id,
          releasedAt: null,
        },
      })).toBe(0);

      await prisma.task.update({
        where: { id: f.task.id },
        data: {
          status: TaskStatus.TODO,
          title: 'Changed after completion',
        },
      });

      const history = await api.workspace(f.user.id, ref);

      expect(history.board.find(row => row.taskId === f.task.id))
        .toMatchObject({
          title: f.task.title,
          status: TaskStatus.DONE,
        });

      expect(history.progress).toBe(50);
    });

    it('enforces one active sprint through concurrent service calls', async () => {
      const f = await fixture();
      const api = service();

      const first = await api.create(f.user.id, details(f));
      const second = await api.create(f.user.id, {
        ...details(f),
        name: 'Second sprint',
      });

      const results = await Promise.allSettled(
        [first, second].map(sprint => api.start(f.user.id, {
          ...scope(f),
          sprintId: sprint.id,
        })),
      );

      expect(results.filter(result =>
        result.status === 'fulfilled',
      )).toHaveLength(1);

      expect(await prisma.sprint.count({
        where: {
          ...scope(f),
          status: SprintStatus.ACTIVE,
        },
      })).toBe(1);
    });

    it('prevents duplicate task assignments through concurrent service calls', async () => {
      const f = await fixture();
      const api = service();

      const first = await api.create(f.user.id, details(f));
      const second = await api.create(f.user.id, details(f));

      const results = await Promise.allSettled(
        [first, second].map(sprint => api.addTask(f.user.id, {
          ...scope(f),
          sprintId: sprint.id,
          taskId: f.task.id,
        })),
      );

      expect(results.filter(result =>
        result.status === 'fulfilled',
      )).toHaveLength(1);

      expect(await prisma.sprintTask.count({
        where: {
          taskId: f.task.id,
          releasedAt: null,
        },
      })).toBe(1);
    });

    it('denies cross-tenant access and cross-project task assignment', async () => {
      const f = await fixture();
      const other = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      await expect(
        api.workspace(other.user.id, scope(f)),
      ).rejects.toThrow();

      await expect(api.addTask(f.user.id, {
        ...scope(f),
        sprintId: sprint.id,
        taskId: other.task.id,
      })).rejects.toThrow();

      await expect(api.workspace(f.user.id, {
        ...scope(f),
        sprintId: (await api.create(
          other.user.id,
          details(other),
        )).id,
      })).rejects.toThrow();
    });

    it('enforces project membership and read-only employee access', async () => {
      const f = await fixture();
      const api = service();

      const employee = await member(f, Role.EMPLOYEE, true);
      const manager = await member(f, Role.MANAGER, true);
      const outsider = await member(f, Role.MANAGER, false);

      expect((await api.workspace(
        employee.id, scope(f),
      )).canManage).toBe(false);

      await expect(
        api.create(employee.id, details(f)),
      ).rejects.toThrow();

      await expect(
        api.create(outsider.id, details(f)),
      ).rejects.toThrow();

      await expect(
        api.workspace(outsider.id, scope(f)),
      ).rejects.toThrow();

      expect((await api.create(
        manager.id, details(f),
      )).status).toBe(SprintStatus.PLANNED);
    });

    it('prevents assigning subtasks and completed tasks', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      const child = await prisma.task.create({
        data: {
          ...scope(f),
          createdById: f.user.id,
          title: 'Subtask',
          parentId: f.task.id,
        },
      });

      const ref = { ...scope(f), sprintId: sprint.id };

      await expect(api.addTask(f.user.id, {
        ...ref,
        taskId: child.id,
      })).rejects.toThrow();

      await prisma.task.update({
        where: { id: f.task.id },
        data: { status: TaskStatus.DONE },
      });

      await expect(api.addTask(f.user.id, {
        ...ref,
        taskId: f.task.id,
      })).rejects.toThrow();
    });

    it('prevents changes to active and completed sprint scope', async () => {
      const f = await fixture();
      const api = service();
      const sprint = await api.create(f.user.id, details(f));

      const ref = { ...scope(f), sprintId: sprint.id };

      await expect(
        api.complete(f.user.id, ref),
      ).rejects.toThrow();

      await api.start(f.user.id, ref);

      await expect(api.addTask(f.user.id, {
        ...ref,
        taskId: f.task.id,
      })).rejects.toThrow();

      await api.complete(f.user.id, ref);

      await expect(
        api.start(f.user.id, ref),
      ).rejects.toThrow();

      await expect(
        api.complete(f.user.id, ref),
      ).rejects.toThrow();
    });

    it('keeps archived projects read-only', async () => {
      const f = await fixture();
      const api = service();

      const sprint = await api.create(f.user.id, details(f));

      await prisma.project.update({
        where: { id: f.project.id },
        data: { status: 'ARCHIVED' },
      });

      expect((await api.workspace(
        f.user.id, scope(f),
      )).canManage).toBe(false);

      await expect(
        api.create(f.user.id, details(f)),
      ).rejects.toThrow();

      await expect(api.start(f.user.id, {
        ...scope(f),
        sprintId: sprint.id,
      })).rejects.toThrow();
    });

    it('rejects invalid names and date ranges', async () => {
      const f = await fixture();
      const api = service();

      await expect(api.create(f.user.id, {
        ...details(f),
        name: '   ',
      })).rejects.toThrow('Invalid sprint details');

      await expect(api.create(f.user.id, {
        ...details(f),
        endDate: new Date(0),
      })).rejects.toThrow('Invalid sprint date range');
    });
  });

  it('creates a planned sprint with a valid initial lifecycle', async () => {
    const f = await fixture();
    const sprint = await createSprint(f);

    expect(sprint.status).toBe(SprintStatus.PLANNED);
    expect(sprint.startedAt).toBeNull();
    expect(sprint.completedAt).toBeNull();
    expect(sprint.baselineTaskCount).toBeNull();
  });

  it('rejects invalid sprint date ranges', async () => {
    const f = await fixture();

    await expect(createSprint(f, {
      endDate: new Date('2026-12-01T00:00:00Z'),
    })).rejects.toThrow();
  });

  it('rejects invalid lifecycle fields', async () => {
    const f = await fixture();

    await expect(createSprint(f, {
      status: SprintStatus.ACTIVE,
    })).rejects.toThrow();

    await expect(createSprint(f, {
      status: SprintStatus.COMPLETED,
      startedAt: new Date(),
      baselineTaskCount: 0,
    })).rejects.toThrow();
  });

  it('allows only one active sprint under concurrent activation', async () => {
    const f = await fixture();

    const a = await createSprint(f);
    const b = await createSprint(f, { name: 'Sprint 2' });

    const results = await Promise.allSettled(
      [a, b].map(sprint => prisma.sprint.update({
        where: { id: sprint.id },
        data: {
          status: SprintStatus.ACTIVE,
          startedAt: new Date(),
          baselineTaskCount: 0,
        },
      })),
    );

    expect(results.filter(result =>
      result.status === 'fulfilled',
    )).toHaveLength(1);

    expect(results.filter(result =>
      result.status === 'rejected',
    )).toHaveLength(1);

    expect(await prisma.sprint.count({
      where: {
        organizationId: f.org.id,
        projectId: f.project.id,
        status: SprintStatus.ACTIVE,
      },
    })).toBe(1);
  });

  it('prevents duplicate current sprint assignments under concurrency', async () => {
    const f = await fixture();

    const a = await createSprint(f);
    const b = await createSprint(f, { name: 'Sprint 2' });

    const results = await Promise.allSettled(
      [a, b].map(sprint => prisma.sprintTask.create({
        data: assignment(f, sprint.id),
      })),
    );

    expect(results.filter(result =>
      result.status === 'fulfilled',
    )).toHaveLength(1);

    expect(await prisma.sprintTask.count({
      where: { taskId: f.task.id, releasedAt: null },
    })).toBe(1);
  });

  it('rejects cross-organization and cross-project assignments', async () => {
    const f = await fixture();
    const other = await fixture();
    const sprint = await createSprint(f);

    await expect(prisma.sprintTask.create({
      data: {
        ...assignment(f, sprint.id),
        taskId: other.task.id,
      },
    })).rejects.toMatchObject({ code: 'P2003' });

    const otherProject = await prisma.project.create({
      data: {
        name: 'Other project',
        organizationId: f.org.id,
        createdById: f.user.id,
      },
    });

    const otherTask = await prisma.task.create({
      data: {
        title: 'Other project task',
        organizationId: f.org.id,
        projectId: otherProject.id,
        createdById: f.user.id,
      },
    });

    await expect(prisma.sprintTask.create({
      data: {
        ...assignment(f, sprint.id),
        taskId: otherTask.id,
      },
    })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('preserves historical assignments while allowing rollover', async () => {
    const f = await fixture();

    const first = await createSprint(f);
    const second = await createSprint(f, { name: 'Sprint 2' });

    const entry = await prisma.sprintTask.create({
      data: assignment(f, first.id),
    });

    await prisma.sprintTask.update({
      where: { id: entry.id },
      data: {
        releasedAt: new Date(),
        statusAtClose: TaskStatus.IN_PROGRESS,
        titleAtClose: f.task.title,
      },
    });

    await prisma.sprintTask.create({
      data: assignment(f, second.id),
    });

    const history = await prisma.sprintTask.findMany({
      where: { taskId: f.task.id },
    });

    expect(history).toHaveLength(2);

    expect(history.find(row => row.id === entry.id))
      .toMatchObject({
        statusAtClose: TaskStatus.IN_PROGRESS,
        titleAtClose: f.task.title,
      });

    expect(history.filter(row => row.releasedAt === null))
      .toHaveLength(1);
  });

  it('rejects inconsistent historical snapshots', async () => {
    const f = await fixture();
    const sprint = await createSprint(f);

    const entry = await prisma.sprintTask.create({
      data: assignment(f, sprint.id),
    });

    await expect(prisma.sprintTask.update({
      where: { id: entry.id },
      data: {
        statusAtClose: TaskStatus.DONE,
        titleAtClose: f.task.title,
      },
    })).rejects.toThrow();
  });
});
