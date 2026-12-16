import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, Role } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { TaskDependenciesService } from './task-dependencies.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { TasksService } from './tasks.service.js';

const url = process.env.TASKFORGE_DEPENDENCY_QA_DATABASE_URL;

describe.skipIf(!url)('Task dependency PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let service: TaskDependenciesService;

  beforeAll(async () => {
    const db = new URL(url!);

    if (
      db.protocol !== 'postgresql:' ||
      db.hostname !== '127.0.0.1' ||
      !db.port ||
      db.username !== 'rag_qa' ||
      db.pathname !== '/taskforge_rag_qa' ||
      process.env.DATABASE_URL !== url
    ) {
      throw new Error('Unsafe dependency test database');
    }

    prisma = new PrismaClient({ datasourceUrl: url });
    await prisma.$connect();

    service = new TaskDependenciesService(
      prisma as unknown as PrismaService,
      {} as TasksService,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function fixture() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic Dependency User',
        email: randomUUID() + '@example.invalid',
        passwordHash: 'synthetic-only',
      },
    });

    const org = await prisma.organization.create({
      data: {
        name: 'Synthetic Dependency Organization',
        slug: 'dependency-' + randomUUID(),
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
        name: 'Synthetic Dependency Project',
        organizationId: org.id,
        createdById: user.id,
      },
    });

    const tasks = await Promise.all(
      ['A', 'B', 'C'].map(title =>
        prisma.task.create({
          data: {
            title,
            organizationId: org.id,
            projectId: project.id,
            createdById: user.id,
          },
        }),
      ),
    );

    return {
      org,
      project,
      a: tasks[0]!,
      b: tasks[1]!,
      c: tasks[2]!,
    };
  }

  async function add(
    f: Awaited<ReturnType<typeof fixture>>,
    taskId: string,
    blockingTaskId: string,
  ) {
    return prisma.$transaction(
      tx => service.addAuthorizedInTransaction(
        tx, f.org.id, f.project.id, taskId, blockingTaskId,
      ),
      { maxWait: 5000, timeout: 15000 },
    );
  }

  it('persists a valid dependency', async () => {
    const f = await fixture();
    await add(f, f.a.id, f.b.id);

    expect(await prisma.taskDependency.count({
      where: { projectId: f.project.id },
    })).toBe(1);
  });

  it('rejects duplicate dependencies', async () => {
    const f = await fixture();
    await add(f, f.a.id, f.b.id);
    await expect(add(f, f.a.id, f.b.id))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects self dependencies', async () => {
    const f = await fixture();
    await expect(add(f, f.a.id, f.a.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects direct cycles', async () => {
    const f = await fixture();
    await add(f, f.a.id, f.b.id);
    await expect(add(f, f.b.id, f.a.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects indirect cycles', async () => {
    const f = await fixture();
    await add(f, f.a.id, f.b.id);
    await add(f, f.b.id, f.c.id);
    await expect(add(f, f.c.id, f.a.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('serializes concurrent opposite dependencies', async () => {
    const f = await fixture();

    const results = await Promise.allSettled([
      add(f, f.a.id, f.b.id),
      add(f, f.b.id, f.a.id),
    ]);

    expect(results.filter(r => r.status === 'fulfilled'))
      .toHaveLength(1);

    expect(results.filter(r => r.status === 'rejected'))
      .toHaveLength(1);

    const rejected = results.find(r => r.status === 'rejected');

    if (rejected?.status === 'rejected') {
      expect(rejected.reason)
        .toBeInstanceOf(BadRequestException);
      expect(rejected.reason.message)
        .toBe('Task dependency would create a cycle');
    }

    expect(await prisma.taskDependency.count({
      where: { projectId: f.project.id },
    })).toBe(1);
  }, 30000);

  it('rejects same-organization cross-project blockers', async () => {
    const f = await fixture();

    const otherProject = await prisma.project.create({
      data: {
        name: 'Synthetic Other Project',
        organizationId: f.org.id,
        createdById: f.a.createdById,
      },
    });

    const otherTask = await prisma.task.create({
      data: {
        title: 'Cross-project blocker',
        organizationId: f.org.id,
        projectId: otherProject.id,
        createdById: f.a.createdById,
      },
    });

    await expect(add(f, f.a.id, otherTask.id))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(await prisma.taskDependency.count({
      where: { projectId: f.project.id },
    })).toBe(0);
  });

  it('rejects cross-organization blockers', async () => {
    const f = await fixture();
    const other = await fixture();

    await expect(add(f, f.a.id, other.a.id))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});
