import { randomUUID } from 'node:crypto';
import { PrismaClient, ProjectStatus, Role } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { CacheService } from '../cache/cache.service.js';
import { ProjectsService } from './projects.service.js';

const url = process.env.TASKFORGE_SEC01_QA_DATABASE_URL;

describe.skipIf(!url)('SEC-01 project authorization PostgreSQL', () => {
  let db: PrismaClient;
  let service: ProjectsService;

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (endpoint.protocol !== 'postgresql:' || endpoint.hostname !== '127.0.0.1' ||
        endpoint.username !== 'tf_attachment_qa' || endpoint.pathname !== '/taskforge_attachment_qa' ||
        !endpoint.port || process.env.DATABASE_URL !== url) {
      throw new Error('Unsafe integration database');
    }
    db = new PrismaClient({ datasourceUrl: url });
    await db.$connect();
    service = new ProjectsService(db as unknown as PrismaService, {
      incrementOrganizationVersion: vi.fn().mockResolvedValue(undefined),
    } as unknown as CacheService);
  }, 20_000);

  afterAll(async () => { await db?.$disconnect(); });

  async function fixture() {
    const user = () => db.user.create({ data: {
      name: 'Synthetic SEC QA', email: `${randomUUID()}@example.invalid`,
      passwordHash: 'synthetic-not-a-login-hash',
    } });
    const [admin, manager, employee] = await Promise.all([user(), user(), user()]);
    const org = await db.organization.create({ data: {
      name: 'Synthetic SEC QA', slug: `sec-qa-${randomUUID()}`,
      members: { create: [
        { userId: admin.id, role: Role.ADMIN },
        { userId: manager.id, role: Role.MANAGER },
        { userId: employee.id, role: Role.EMPLOYEE },
      ] },
    } });
    const project = await db.project.create({ data: {
      organizationId: org.id, createdById: admin.id, name: 'Original',
    } });
    await db.projectMember.create({ data: { projectId: project.id, userId: manager.id, organizationId: org.id } });
    return { admin, manager, employee, org, project };
  }

  // Start an operation while a concurrent transaction holds a conflicting row
  // lock. Capture its rejection immediately; release the lock by committing.
  it('rejects a project update after a concurrent role demotion', async () => {
    const { manager, org, project } = await fixture();
    let result: Promise<unknown> | undefined;
    await db.$transaction(async tx => {
      await tx.organizationMember.update({
        where: { userId_organizationId: { userId: manager.id, organizationId: org.id } },
        data: { role: Role.EMPLOYEE },
      });
      result = service.update(manager.id, { organizationId: org.id, projectId: project.id, name: 'Denied' })
        .then(value => value, (error: unknown) => error);
      await new Promise(resolve => setTimeout(resolve, 150));
    });
    expect(await result).toBeInstanceOf(ForbiddenException);
    expect((await db.project.findUniqueOrThrow({ where: { id: project.id } })).name).toBe('Original');
  }, 20_000);

  it('rejects team changes after a concurrent project archive', async () => {
    const { admin, employee, org, project } = await fixture();
    let result: Promise<unknown> | undefined;
    await db.$transaction(async tx => {
      await tx.project.update({ where: { id: project.id }, data: { status: ProjectStatus.ARCHIVED } });
      result = service.addMember(admin.id, org.id, project.id, employee.id)
        .then(value => value, (error: unknown) => error);
      await new Promise(resolve => setTimeout(resolve, 150));
    });
    expect(await result).toBeInstanceOf(BadRequestException);
    expect(await db.projectMember.count({ where: { projectId: project.id, userId: employee.id } })).toBe(0);
  }, 20_000);

  it('rejects a manager team change after concurrent target promotion', async () => {
    const { manager, employee, org, project } = await fixture();
    let result: Promise<unknown> | undefined;
    await db.$transaction(async tx => {
      await tx.organizationMember.update({
        where: { userId_organizationId: { userId: employee.id, organizationId: org.id } },
        data: { role: Role.MANAGER },
      });
      result = service.addMember(manager.id, org.id, project.id, employee.id)
        .then(value => value, (error: unknown) => error);
      await new Promise(resolve => setTimeout(resolve, 150));
    });
    expect(await result).toBeInstanceOf(ForbiddenException);
    expect(await db.projectMember.count({ where: { projectId: project.id, userId: employee.id } })).toBe(0);
  }, 20_000);

  it('allows an authorized write and rejects another organization', async () => {
    const { admin, org, project } = await fixture();
    const outsider = await fixture();
    await expect(service.update(admin.id, { organizationId: org.id, projectId: project.id, name: 'Allowed' }))
      .resolves.toMatchObject({ name: 'Allowed' });
    await expect(service.archive(outsider.admin.id, org.id, project.id)).rejects.toBeInstanceOf(ForbiddenException);
    expect((await db.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe(ProjectStatus.ACTIVE);
  }, 20_000);
});
