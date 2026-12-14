import { describe, expect, it, vi } from 'vitest';
import { ProjectStatus, Role } from '@prisma/client';
import { ProjectsService } from './projects.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { CacheService } from '../cache/cache.service.js';

const ORG = 'org-1';
const USER = 'user-1';

const project = {
  id: 'project-1',
  organizationId: ORG,
  name: 'Product Development',
  description: null,
  status: ProjectStatus.ACTIVE,
  createdById: USER,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-02T10:00:00.000Z'),
};

function setup(cached: unknown, role: Role = Role.ADMIN) {
  const prisma = {
    organizationMember: {
      findFirst: vi.fn().mockResolvedValue({ role }),
    },
    project: {
      findMany: vi.fn().mockResolvedValue([project]),
    },
  };

  const cache = {
    getOrganizationVersion: vi.fn().mockResolvedValue(1),
    getJson: vi.fn().mockResolvedValue(cached),
    setJson: vi.fn().mockResolvedValue(undefined),
  };

  const service = new ProjectsService(
    prisma as unknown as PrismaService,
    cache as unknown as CacheService,
  );

  return { service, prisma, cache };
}

describe('project cache date serialization', () => {
  it('restores dates after a Redis JSON round trip', async () => {
    const serialized: unknown = JSON.parse(JSON.stringify([project]));
    const { service, prisma } = setup(serialized);

    const result = await service.list(USER, ORG, true);

    expect(result[0].createdAt).toBeInstanceOf(Date);
    expect(result[0].updatedAt).toBeInstanceOf(Date);
    expect(result[0]).toEqual(project);
    expect(prisma.project.findMany).not.toHaveBeenCalled();
  });

  it('returns database results on a cache miss', async () => {
    const { service, prisma, cache } = setup(null);

    expect(await service.list(USER, ORG, true)).toEqual([project]);
    expect(prisma.project.findMany).toHaveBeenCalledOnce();
    expect(cache.setJson).toHaveBeenCalledOnce();
  });

  it('falls back to the database for invalid cached dates', async () => {
    const { service, prisma } = setup([
      { ...project, createdAt: 'invalid-date' },
    ]);

    expect(await service.list(USER, ORG, true)).toEqual([project]);
    expect(prisma.project.findMany).toHaveBeenCalledOnce();
  });

  it('rejects cached entries from another organization', async () => {
    const { service, prisma } = setup([
      { ...project, organizationId: 'other-org' },
    ]);

    expect(await service.list(USER, ORG, true)).toEqual([project]);
    expect(prisma.project.findMany).toHaveBeenCalledOnce();
  });

  it('preserves the membership-filtered path for restricted roles', async () => {
    const { service, prisma, cache } = setup([project], Role.EMPLOYEE);

    await service.list(USER, ORG, true);

    expect(cache.getJson).not.toHaveBeenCalled();

    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG,
        members: {
          some: { userId: USER, organizationId: ORG },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  });
});
