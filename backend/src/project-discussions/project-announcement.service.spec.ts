import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AnnouncementPriority, ProjectStatus, Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectAnnouncementService } from './project-announcement.service.js';
import { ProjectAnnouncementResolver } from './project-announcement.resolver.js';

const USER = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const ORG = '10000000-0000-4000-8000-000000000003';
const PROJECT = '10000000-0000-4000-8000-000000000004';
const ANNOUNCEMENT = '10000000-0000-4000-8000-000000000005';

const row = {
  id: ANNOUNCEMENT,
  organizationId: ORG,
  projectId: PROJECT,
  authorId: USER,
  title: 'Release window',
  body: 'The release starts tomorrow.',
  priority: AnnouncementPriority.IMPORTANT,
  pinned: false,
  editedById: null,
  pinnedById: null,
  deletedAt: null,
  deletedById: null,
  createdAt: new Date('2026-12-14T06:00:00.000Z'),
  updatedAt: new Date('2026-12-14T06:00:00.000Z'),
  author: { id: USER, name: 'Manager' },
};

function setup(role: Role, options: {
  status?: ProjectStatus;
  inProject?: boolean;
  inserted?: number;
  existing?: typeof row | null;
} = {}) {
  const raw = vi.fn()
    .mockResolvedValueOnce([{ status: options.status ?? ProjectStatus.ACTIVE }])
    .mockResolvedValueOnce([{ role }]);
  if (role !== Role.ADMIN) raw.mockResolvedValueOnce(options.inProject === false ? [] : [{ id: 'membership' }]);
  const tx = {
    $queryRaw: raw,
    $executeRaw: vi.fn().mockResolvedValue(options.inserted ?? 1),
    projectAnnouncement: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(options.existing === undefined ? row : options.existing),
      findFirstOrThrow: vi.fn().mockResolvedValue(row),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    $transaction: vi.fn().mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  const notifications = { createAnnouncementFanout: vi.fn().mockResolvedValue(2) };
  return {
    tx,
    notifications,
    service: new ProjectAnnouncementService(prisma as never, notifications as never),
  };
}

const createInput = {
  clientMutationId: ANNOUNCEMENT,
  organizationId: ORG,
  projectId: PROJECT,
  title: ' Release window ',
  body: ' The release starts tomorrow. ',
  priority: AnnouncementPriority.IMPORTANT,
  pinned: false,
};

describe('ProjectAnnouncementService authorization and publication', () => {
  it('allows an employee project member to read but exposes only live scoped rows', async () => {
    const { service, tx } = setup(Role.EMPLOYEE);
    await service.list(USER, { organizationId: ORG, projectId: PROJECT, first: 20 });
    expect(tx.projectAnnouncement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: ORG, projectId: PROJECT, deletedAt: null }),
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: 21,
      include: { author: { select: { id: true, name: true } } },
    }));
  });

  it('rejects employee publication server-side', async () => {
    const { service, tx } = setup(Role.EMPLOYEE);
    await expect(service.create(USER, createInput)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects every employee write path when mutations bypass the UI', async () => {
    const update = setup(Role.EMPLOYEE);
    const updateResolver = new ProjectAnnouncementResolver(update.service);
    await expect(updateResolver.updateProjectAnnouncement({ id: USER }, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT, title: 'Changed',
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(update.tx.projectAnnouncement.updateMany).not.toHaveBeenCalled();

    const pin = setup(Role.EMPLOYEE);
    const pinResolver = new ProjectAnnouncementResolver(pin.service);
    await expect(pinResolver.setProjectAnnouncementPin({ id: USER }, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT, pinned: true,
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(pin.tx.projectAnnouncement.updateMany).not.toHaveBeenCalled();

    const removal = setup(Role.EMPLOYEE);
    const removalResolver = new ProjectAnnouncementResolver(removal.service);
    await expect(removalResolver.deleteProjectAnnouncement({ id: USER }, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT,
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(removal.tx.projectAnnouncement.updateMany).not.toHaveBeenCalled();
  });

  it('requires a manager to be a current project member', async () => {
    const { service, tx } = setup(Role.MANAGER, { inProject: false });
    await expect(service.create(USER, createInput)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('allows an organization admin without project membership and atomically fans out once', async () => {
    const { service, tx, notifications } = setup(Role.ADMIN);
    const result = await service.create(USER, createInput);
    expect(result.id).toBe(ANNOUNCEMENT);
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(notifications.createAnnouncementFanout).toHaveBeenCalledWith(tx, {
      organizationId: ORG,
      projectId: PROJECT,
      announcementId: ANNOUNCEMENT,
      authorId: USER,
    });
  });

  it('denies archived and organization/project mismatched scopes before reading rows', async () => {
    const { service, tx } = setup(Role.ADMIN, { status: ProjectStatus.ARCHIVED });
    await expect(service.list(USER, { organizationId: ORG, projectId: PROJECT, first: 20 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectAnnouncement.findMany).not.toHaveBeenCalled();

    const missing = setup(Role.ADMIN);
    missing.tx.$queryRaw.mockReset().mockResolvedValueOnce([]);
    await expect(missing.service.list(USER, { organizationId: ORG, projectId: PROJECT, first: 20 })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    { ...createInput, title: '   ' },
    { ...createInput, body: '\u0000unsafe' },
    { ...createInput, title: 'x'.repeat(121) },
  ])('rejects invalid announcement text before a transaction', async invalid => {
    const { service, tx } = setup(Role.ADMIN);
    await expect(service.create(USER, invalid)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('returns an exact duplicate publication retry without sending notifications again', async () => {
    const { service, notifications } = setup(Role.MANAGER, { inserted: 0 });
    const result = await service.create(USER, createInput);
    expect(result.id).toBe(ANNOUNCEMENT);
    expect(notifications.createAnnouncementFanout).not.toHaveBeenCalled();
  });

  it('rejects a duplicate publication identifier with changed content', async () => {
    const { service, notifications } = setup(Role.MANAGER, { inserted: 0 });
    await expect(service.create(USER, { ...createInput, title: 'Different' })).rejects.toBeInstanceOf(BadRequestException);
    expect(notifications.createAnnouncementFanout).not.toHaveBeenCalled();
  });

  it('does not commit publication when transactional fan-out fails', async () => {
    const { service, notifications } = setup(Role.MANAGER);
    notifications.createAnnouncementFanout.mockRejectedValue(new Error('fan-out failed'));
    await expect(service.create(USER, createInput)).rejects.toThrow('fan-out failed');
  });
});

describe('ProjectAnnouncementService update policy', () => {
  it('allows managers to edit and delete their own live announcements', async () => {
    const edit = setup(Role.MANAGER);
    edit.tx.$queryRaw.mockResolvedValueOnce([row]);
    await edit.service.update(USER, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT, title: 'Changed',
    });
    expect(edit.tx.projectAnnouncement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ANNOUNCEMENT, organizationId: ORG, projectId: PROJECT, deletedAt: null },
        data: expect.objectContaining({ title: 'Changed', editedById: USER }),
      }),
    );

    const removal = setup(Role.MANAGER);
    removal.tx.$queryRaw.mockResolvedValueOnce([row]);
    await removal.service.remove(USER, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT,
    });
    expect(removal.tx.projectAnnouncement.updateMany).toHaveBeenCalled();
  });

  it('allows admins to edit announcements from another author', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockResolvedValueOnce([{ ...row, authorId: OTHER }]);
    await service.update(USER, {
      organizationId: ORG, projectId: PROJECT,
      announcementId: ANNOUNCEMENT, title: 'Admin correction',
    });
    expect(tx.projectAnnouncement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: 'Admin correction', editedById: USER }),
      }),
    );
  });

  it('lets a project manager pin any live announcement', async () => {
    const { service, tx } = setup(Role.MANAGER);
    tx.$queryRaw.mockResolvedValueOnce([{ ...row, authorId: OTHER }]);
    await service.setPinned(USER, { organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT, pinned: true });
    expect(tx.projectAnnouncement.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: ANNOUNCEMENT, organizationId: ORG, projectId: PROJECT, deletedAt: null },
      data: { pinned: true, pinnedById: USER },
    }));
  });

  it('prevents a manager editing or deleting another author announcement', async () => {
    const edit = setup(Role.MANAGER);
    edit.tx.$queryRaw.mockResolvedValueOnce([{ ...row, authorId: OTHER }]);
    await expect(edit.service.update(USER, {
      organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT, title: 'Changed',
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(edit.tx.projectAnnouncement.updateMany).not.toHaveBeenCalled();

    const removal = setup(Role.MANAGER);
    removal.tx.$queryRaw.mockResolvedValueOnce([{ ...row, authorId: OTHER }]);
    await expect(removal.service.remove(USER, {
      organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT,
    })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('soft-deletes within scope and clears pin state without erasing audit content', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockResolvedValueOnce([row]);
    await service.remove(USER, { organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT });
    expect(tx.projectAnnouncement.updateMany).toHaveBeenCalledWith({
      where: { id: ANNOUNCEMENT, organizationId: ORG, projectId: PROJECT, deletedAt: null },
      data: { deletedAt: expect.any(Date), deletedById: USER, pinned: false, pinnedById: null },
    });
  });

  it('does not expose deleted or foreign-scope records to mutations', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.setPinned(USER, {
      organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT, pinned: true,
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uses the pinned/newest cursor ordering with a maximum page of 50', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.projectAnnouncement.findMany.mockResolvedValue([
      row,
      { ...row, id: '10000000-0000-4000-8000-000000000006', pinned: false },
    ]);
    const page = await service.list(USER, { organizationId: ORG, projectId: PROJECT, first: 1 });
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeTruthy();
    await expect(service.list(USER, { organizationId: ORG, projectId: PROJECT, first: 51 })).rejects.toBeInstanceOf(BadRequestException);
  });
});
