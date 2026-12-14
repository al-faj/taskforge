import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, Role } from '@prisma/client';

const url = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!url)('Task schedule PostgreSQL integration', () => {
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
        name: 'Synthetic Timeline User',
        email: `${randomUUID()}@example.invalid`,
        passwordHash: 'synthetic-only',
      },
    });

    const org = await prisma.organization.create({
      data: {
        name: 'Synthetic Timeline Organization',
        slug: `timeline-${randomUUID()}`,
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
        name: 'Synthetic Timeline Project',
        organizationId: org.id,
        createdById: user.id,
      },
    });

    return prisma.task.create({
      data: {
        title: 'Synthetic scheduled task',
        organizationId: org.id,
        projectId: project.id,
        createdById: user.id,
      },
    });
  }

  const start = new Date('2027-01-01T00:00:00Z');
  const end = new Date('2027-01-10T00:00:00Z');

  it('preserves existing tasks without start dates', async () => {
    const task = await fixture();
    expect(task.startDate).toBeNull();
  });

  it('persists a valid schedule', async () => {
    const task = await fixture();

    const saved = await prisma.task.update({
      where: { id: task.id },
      data: { startDate: start, dueDate: end },
    });

    expect(saved.startDate).toEqual(start);
    expect(saved.dueDate).toEqual(end);
  });

  it('rejects invalid schedules at database level', async () => {
    const task = await fixture();

    await expect(prisma.task.update({
      where: { id: task.id },
      data: { startDate: end, dueDate: start },
    })).rejects.toThrow();

    const saved = await prisma.task.findUniqueOrThrow({
      where: { id: task.id },
    });

    expect(saved.startDate).toBeNull();
    expect(saved.dueDate).toBeNull();
  });

  it('prevents conflicting concurrent date changes', async () => {
    const task = await fixture();

    const results = await Promise.allSettled([
      prisma.task.update({
        where: { id: task.id },
        data: { startDate: end },
      }),
      prisma.task.update({
        where: { id: task.id },
        data: { dueDate: start },
      }),
    ]);

    expect(results.filter(r => r.status === 'fulfilled'))
      .toHaveLength(1);

    expect(results.filter(r => r.status === 'rejected'))
      .toHaveLength(1);
  });
});
