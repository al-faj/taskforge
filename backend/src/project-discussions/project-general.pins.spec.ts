import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, ProjectStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectGeneralService } from './project-general.service.js';

const userId = '10000000-0000-4000-8000-000000000001';
const organizationId = '10000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000003';
const messageId = '10000000-0000-4000-8000-000000000004';

function setup(role: Role = Role.MANAGER, inProject = true, lockedMessage = true) {
  const raw = vi.fn().mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }]).mockResolvedValueOnce([{ role }]);
  if (role !== Role.ADMIN) raw.mockResolvedValueOnce(inProject ? [{ id: 'project-member' }] : []);
  raw.mockResolvedValueOnce(lockedMessage ? [{ id: messageId, pinnedAt: null }] : []);
  const tx = {
    $queryRaw: raw,
    projectGeneralMessage: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirstOrThrow: vi.fn().mockResolvedValue({ id: messageId, author: { id: userId, name: 'Team' } }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = { $transaction: vi.fn().mockImplementation(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)) };
  return { service: new ProjectGeneralService(prisma as never, { createGeneralForRecipient: vi.fn() } as never), tx };
}

describe('Project General pin/unpin permissions', () => {
  it('denies employees pinning even if they are members', async () => {
    const { service, tx } = setup(Role.EMPLOYEE);
    await expect(service.setPinned(userId, organizationId, projectId, messageId, true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.updateMany).not.toHaveBeenCalled();
  });
  it('denies manager access without project membership', async () => {
    const { service, tx } = setup(Role.MANAGER, false);
    await expect(service.setPinned(userId, organizationId, projectId, messageId, true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.updateMany).not.toHaveBeenCalled();
  });
  it('allows authorized manager to pin only within requested org/project', async () => {
    const { service, tx } = setup();
    await service.setPinned(userId, organizationId, projectId, messageId, true);
    expect(tx.projectGeneralMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: messageId, organizationId, projectId, deletedAt: null },
      data: { pinnedAt: expect.any(Date), pinnedById: userId },
    }));
  });
  it('allows admin to unpin', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockReset()
      .mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }])
      .mockResolvedValueOnce([{ role: Role.ADMIN }])
      .mockResolvedValueOnce([{ id: messageId, pinnedAt: new Date() }]);
    await service.setPinned(userId, organizationId, projectId, messageId, false);
    expect(tx.projectGeneralMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { pinnedAt: null, pinnedById: null },
    }));
  });
  it('refuses pinning deleted or foreign-project messages', async () => {
    const { service, tx } = setup(Role.ADMIN, true, false);
    await expect(service.setPinned(userId, organizationId, projectId, messageId, true)).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.projectGeneralMessage.updateMany).not.toHaveBeenCalled();
  });
  it('checks membership before returning pinned messages', async () => {
    const { service, tx } = setup(Role.EMPLOYEE, false);
    await expect(service.pinned(userId, organizationId, projectId)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.findMany).not.toHaveBeenCalled();
  });
  it('lists only live pinned messages in selected project', async () => {
    const { service, tx } = setup(Role.ADMIN);
    await service.pinned(userId, organizationId, projectId);
    expect(tx.projectGeneralMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId, projectId, deletedAt: null, pinnedAt: { not: null } },
      take: 25,
    }));
  });
});
