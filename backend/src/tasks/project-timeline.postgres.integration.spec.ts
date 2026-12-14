import { TasksService } from './tasks.service.js';

import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { ProjectTimelineResolver } from './project-timeline.resolver.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { formatGraphQLError } from '../common/graphql/format-error.js';
import './entities/task.entity.js';

import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';
import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  PrismaClient,
  ProjectStatus,
  Role,
  TaskStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProjectTimelineService } from './project-timeline.service.js';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!url)('Project timeline PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let service: ProjectTimelineService;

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

    service = new ProjectTimelineService(
      prisma as unknown as PrismaService,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });


  it('verifies real GraphQL HTTP authorization', async () => {
    const f = await fixture();
    const other = await fixture();
    const employee = await addMember(f, Role.EMPLOYEE, true);
    const outsider = await addMember(f, Role.MANAGER, false);
    const secret = randomUUID() + randomUUID();

    const module = await Test.createTestingModule({
      imports: [
        JwtModule.register({ secret }),
        GraphQLModule.forRoot<ApolloDriverConfig>({
          driver: ApolloDriver,
          autoSchemaFile: true,
          context: ({ req }) => ({ req }),
          formatError: (formatted, error) =>
            formatGraphQLError(formatted, error),
        }),
      ],
      providers: [
        ProjectTimelineResolver,
        JwtAuthGuard,
        { provide: PrismaService, useValue: prisma },
        { provide: ProjectTimelineService, useValue: service },
      ],
    }).compile();

    const app = module.createNestApplication();

    try {
      await app.listen(0, '127.0.0.1');

      const endpoint = (await app.getUrl()) + '/graphql';
      const jwt = module.get(JwtService);
      const token = (id: string) =>
        jwt.sign({ sub: id }, {
          algorithm: 'HS256',
          expiresIn: 60,
        });

      const query = `
        query Timeline($organizationId: ID!, $projectId: ID!) {
          projectTimeline(
            organizationId: $organizationId,
            projectId: $projectId
          ) {
            projectId archived canEditSchedule progress
            tasks {
              id parentId title status priority assigneeId
              startDate dueDate progress
            }
            dependencies { taskId blockingTaskId }
          }
        }
      `;

      async function request(
        organizationId: string,
        projectId: string,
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
            variables: { organizationId, projectId },
          }),
        });

        return response.json();
      }

      const admin = await request(
        f.org.id, f.project.id, token(f.admin.id),
      );

      expect(admin.errors).toBeUndefined();
      expect(admin.data.projectTimeline).toMatchObject({
        projectId: f.project.id,
        canEditSchedule: true,
      });

      const employeeResult = await request(
        f.org.id, f.project.id, token(employee.id),
      );

      expect(employeeResult.errors).toBeUndefined();
      expect(employeeResult.data.projectTimeline.canEditSchedule)
        .toBe(false);

      const denied = [
        await request(f.org.id, f.project.id),
        await request(f.org.id, f.project.id, 'invalid-token'),
        await request(f.org.id, f.project.id, token(outsider.id)),
        await request(other.org.id, other.project.id, token(f.admin.id)),
        await request(f.org.id, other.project.id, token(f.admin.id)),
        await request('invalid-id', f.project.id, token(f.admin.id)),
      ];

      for (const result of denied) {
        expect(result.errors?.length).toBeGreaterThan(0);
        expect(result.data?.projectTimeline ?? null).toBeNull();
      }

      expect(denied[0].errors[0].message)
        .toBe('Missing access token');

      expect(denied[1].errors[0].message)
        .toBe('Invalid or expired access token');
    } finally {
      await app.close();
    }
  }, 30000);


  function taskService() {
    return new TasksService(
      prisma as unknown as PrismaService,
      {} as ConstructorParameters<typeof TasksService>[1],
      {} as ConstructorParameters<typeof TasksService>[2],
    );
  }

  async function createChild(
    f: Awaited<ReturnType<typeof fixture>>,
  ) {
    return prisma.task.create({
      data: {
        title: 'Synthetic scheduled subtask',
        organizationId: f.org.id,
        projectId: f.project.id,
        createdById: f.admin.id,
        parentId: f.task.id,
      },
    });
  }

  it('persists real task and subtask schedules', async () => {
    const f = await fixture();
    const child = await createChild(f);
    const tasks = taskService();

    const startDate = new Date('2027-01-01T10:00:00Z');
    const dueDate = new Date('2027-01-10T10:00:00Z');

    await tasks.update(f.admin.id, {
      organizationId: f.org.id,
      taskId: f.task.id,
      startDate,
      dueDate,
    });

    await tasks.updateSubtask(f.admin.id, {
      organizationId: f.org.id,
      taskId: child.id,
      startDate,
      dueDate,
    });

    const timeline = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    for (const id of [f.task.id, child.id]) {
      expect(timeline.tasks.find(task => task.id === id))
        .toMatchObject({ startDate, dueDate });
    }

    expect(
      timeline.tasks.find(task => task.id === child.id)?.parentId,
    ).toBe(f.task.id);

    await tasks.updateSubtask(f.admin.id, {
      organizationId: f.org.id,
      taskId: child.id,
      startDate: null,
    });

    const stored = await prisma.task.findUniqueOrThrow({
      where: { id: child.id },
    });

    expect(stored.startDate).toBeNull();
    expect(stored.dueDate).toEqual(dueDate);
  });

  it('rejects invalid subtask schedules without changing stored data', async () => {
    const f = await fixture();
    const child = await createChild(f);
    const tasks = taskService();

    await expect(tasks.updateSubtask(f.admin.id, {
      organizationId: f.org.id,
      taskId: child.id,
      startDate: new Date('2027-01-20T10:00:00Z'),
      dueDate: new Date('2027-01-10T10:00:00Z'),
    })).rejects.toThrow('Invalid task date range');

    const stored = await prisma.task.findUniqueOrThrow({
      where: { id: child.id },
    });

    expect(stored.startDate).toBeNull();
    expect(stored.dueDate).toBeNull();
  });

  it('enforces role and tenant isolation when editing subtask schedules', async () => {
    const f = await fixture();
    const other = await fixture();
    const child = await createChild(f);

    const employee = await addMember(f, Role.EMPLOYEE, true);
    const outsider = await addMember(f, Role.MANAGER, false);
    const manager = await addMember(f, Role.MANAGER, true);

    const tasks = taskService();
    const startDate = new Date('2027-01-01T10:00:00Z');

    const input = {
      organizationId: f.org.id,
      taskId: child.id,
      startDate,
    };

    for (const userId of [
      employee.id,
      outsider.id,
      other.admin.id,
    ]) {
      await expect(
        tasks.updateSubtask(userId, input),
      ).rejects.toThrow();
    }

    expect((await prisma.task.findUniqueOrThrow({
      where: { id: child.id },
    })).startDate).toBeNull();

    await tasks.updateSubtask(manager.id, input);

    expect((await prisma.task.findUniqueOrThrow({
      where: { id: child.id },
    })).startDate).toEqual(startDate);
  });

  it('rejects schedule changes in archived projects', async () => {
    const f = await fixture();
    const child = await createChild(f);
    const tasks = taskService();

    await prisma.project.update({
      where: { id: f.project.id },
      data: { status: ProjectStatus.ARCHIVED },
    });

    await expect(tasks.updateSubtask(f.admin.id, {
      organizationId: f.org.id,
      taskId: child.id,
      startDate: new Date('2027-01-01T10:00:00Z'),
    })).rejects.toThrow();

    expect((await prisma.task.findUniqueOrThrow({
      where: { id: child.id },
    })).startDate).toBeNull();
  });

  async function createUser() {
    return prisma.user.create({
      data: {
        name: 'Synthetic Timeline User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'synthetic-only',
      },
    });
  }

  async function fixture() {
    const admin = await createUser();

    const org = await prisma.organization.create({
      data: {
        name: 'Synthetic Timeline Organization',
        slug: `timeline-${randomUUID()}`,
      },
    });

    await prisma.organizationMember.create({
      data: {
        userId: admin.id,
        organizationId: org.id,
        role: Role.ADMIN,
      },
    });

    const project = await prisma.project.create({
      data: {
        name: 'Synthetic Timeline Project',
        organizationId: org.id,
        createdById: admin.id,
      },
    });

    const task = await prisma.task.create({
      data: {
        title: 'Synthetic timeline task',
        organizationId: org.id,
        projectId: project.id,
        createdById: admin.id,
      },
    });

    return { admin, org, project, task };
  }

  async function addMember(
    f: Awaited<ReturnType<typeof fixture>>,
    role: Role,
    includeProject: boolean,
  ) {
    const user = await createUser();

    await prisma.organizationMember.create({
      data: {
        userId: user.id,
        organizationId: f.org.id,
        role,
      },
    });

    if (includeProject) {
      await prisma.projectMember.create({
        data: {
          userId: user.id,
          organizationId: f.org.id,
          projectId: f.project.id,
        },
      });
    }

    return user;
  }

  it('returns the real timeline for an organization admin', async () => {
    const f = await fixture();

    const result = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(result.projectId).toBe(f.project.id);
    expect(result.canEditSchedule).toBe(true);
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0].id).toBe(f.task.id);
    expect(result.tasks[0].startDate).toBeNull();
  });

  it('rejects cross-tenant access', async () => {
    const a = await fixture();
    const b = await fixture();

    await expect(
      service.get(a.admin.id, b.org.id, b.project.id),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.get(a.admin.id, a.org.id, b.project.id),
    ).rejects.toThrow(NotFoundException);
  });

  it.each([Role.MANAGER, Role.EMPLOYEE])(
    'rejects non-project members with role %s',
    async (role) => {
      const f = await fixture();
      const user = await addMember(f, role, false);

      await expect(
        service.get(user.id, f.org.id, f.project.id),
      ).rejects.toThrow(ForbiddenException);
    },
  );

  it.each([Role.MANAGER, Role.EMPLOYEE])(
    'enforces timeline permissions for project role %s',
    async (role) => {
      const f = await fixture();
      const user = await addMember(f, role, true);

      const result = await service.get(
        user.id,
        f.org.id,
        f.project.id,
      );

      expect(result.tasks).toHaveLength(1);
      expect(result.canEditSchedule).toBe(
        role === Role.MANAGER,
      );
    },
  );

  it('returns archived projects as read-only', async () => {
    const f = await fixture();

    await prisma.project.update({
      where: { id: f.project.id },
      data: { status: ProjectStatus.ARCHIVED },
    });

    const result = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(result.archived).toBe(true);
    expect(result.canEditSchedule).toBe(false);
  });

  it('preserves stored task schedules and progress', async () => {
    const f = await fixture();

    const start = new Date('2027-01-01T00:00:00Z');
    const due = new Date('2027-01-10T00:00:00Z');

    await prisma.task.update({
      where: { id: f.task.id },
      data: {
        startDate: start,
        dueDate: due,
        status: TaskStatus.DONE,
      },
    });

    const result = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(result.tasks[0].startDate).toEqual(start);
    expect(result.tasks[0].dueDate).toEqual(due);
    expect(result.tasks[0].progress).toBe(100);
    expect(result.progress).toBe(100);
  });

  it('excludes deleted tasks and their dependency edges', async () => {
    const f = await fixture();

    const blocker = await prisma.task.create({
      data: {
        title: 'Synthetic blocker',
        organizationId: f.org.id,
        projectId: f.project.id,
        createdById: f.admin.id,
      },
    });

    await prisma.taskDependency.create({
      data: {
        organizationId: f.org.id,
        projectId: f.project.id,
        taskId: f.task.id,
        blockingTaskId: blocker.id,
      },
    });

    const before = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(before.tasks).toHaveLength(2);
    expect(before.dependencies).toEqual([
      {
        taskId: f.task.id,
        blockingTaskId: blocker.id,
      },
    ]);

    await prisma.task.update({
      where: { id: blocker.id },
      data: { deletedAt: new Date() },
    });

    const after = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(after.tasks).toHaveLength(1);
    expect(after.dependencies).toEqual([]);
  });

  it('does not expose tasks from another project', async () => {
    const f = await fixture();

    const other = await prisma.project.create({
      data: {
        name: 'Another Synthetic Project',
        organizationId: f.org.id,
        createdById: f.admin.id,
      },
    });

    const hidden = await prisma.task.create({
      data: {
        title: 'Task outside requested project',
        organizationId: f.org.id,
        projectId: other.id,
        createdById: f.admin.id,
      },
    });

    const result = await service.get(
      f.admin.id,
      f.org.id,
      f.project.id,
    );

    expect(result.tasks.map(task => task.id))
      .not.toContain(hidden.id);

    expect(result.tasks).toHaveLength(1);
  });
});
