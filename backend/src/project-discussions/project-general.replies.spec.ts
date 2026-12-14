import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectStatus, Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectGeneralService } from './project-general.service.js';

const actor = '10000000-0000-4000-8000-000000000001';
const organizationId = '10000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000003';
const root = '10000000-0000-4000-8000-000000000004';

function setup(role: Role = Role.EMPLOYEE, isMember = true, isValidRoot = true) {
  const raw = vi.fn()
    .mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }])
    .mockResolvedValueOnce([{ role }]);
  if (role !== Role.ADMIN) raw.mockResolvedValueOnce(isMember ? [{ id: 'membership' }] : []);
  raw.mockResolvedValueOnce(isValidRoot ? [{ id: root }] : []);
  const tx = {
    $queryRaw: raw,
    projectGeneralMessage: {
      create: vi.fn().mockResolvedValue({ id: 'reply', content: 'reply' }),
      findFirst: vi.fn().mockResolvedValue(isValidRoot ? { id: root } : null),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  const prisma = { $transaction: vi.fn().mockImplementation(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)) };
  return { service: new ProjectGeneralService(prisma as never, { createGeneralForRecipient: vi.fn() } as never), tx };
}

const input = { organizationId, projectId, parentId: root, content: ' Reply to project decision ' };

describe('Project General one-level replies', () => {
  it('allows an authorized project member to reply, binding to the selected root', async () => {
    const { service, tx } = setup();
    await service.create(actor, input);
    expect(tx.projectGeneralMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { organizationId, projectId, parentId: root, authorId: actor, content: 'Reply to project decision' },
    }));
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });
  it('rejects a non-member before parent lookup or insertion', async () => {
    const { service, tx } = setup(Role.EMPLOYEE, false);
    await expect(service.create(actor, input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('rejects missing, deleted, foreign-project and nested parent IDs', async () => {
    const { service, tx } = setup(Role.ADMIN, true, false);
    await expect(service.create(actor, input)).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('lists only replies under an authorized parent with cursor pagination', async () => {
    const { service, tx } = setup(Role.ADMIN);
    await service.list(actor, { organizationId, projectId, parentMessageId: root, first: 30 });
    expect(tx.projectGeneralMessage.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: root, organizationId, projectId, parentId: null },
    }));
    expect(tx.projectGeneralMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId, projectId, parentId: root }),
      take: 31,
    }));
  });
  it('does not reveal replies when parent belongs to another project', async () => {
    const { service, tx } = setup(Role.ADMIN, true, false);
    await expect(service.list(actor, { organizationId, projectId, parentMessageId: root, first: 30 })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.projectGeneralMessage.findMany).not.toHaveBeenCalled();
  });
  it('keeps root pagination isolated from replies', async () => {
    const { service, tx } = setup(Role.ADMIN);
    await service.list(actor, { organizationId, projectId, first: 30 });
    expect(tx.projectGeneralMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId, projectId, parentId: null }),
    }));
  });
  it('rejects invalid pagination limits before touching data', async () => {
    const { service, tx } = setup(Role.ADMIN);
    await expect(service.list(actor, { organizationId, projectId, parentMessageId: root, first: 101 })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectGeneralMessage.findMany).not.toHaveBeenCalled();
  });
});
