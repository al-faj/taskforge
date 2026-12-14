import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectStatus, Role } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectGeneralService } from './project-general.service.js';

const userId = '10000000-0000-4000-8000-000000000001';
const organizationId = '10000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000003';
const messageId = '10000000-0000-4000-8000-000000000004';
function setup(role: Role = Role.EMPLOYEE, inProject = true, status: ProjectStatus = ProjectStatus.ACTIVE) {
  const raw = vi.fn()
    .mockResolvedValueOnce([{ status }])
    .mockResolvedValueOnce([{ role }]);
  if (role !== Role.ADMIN) raw.mockResolvedValueOnce(inProject ? [{ id: 'member' }] : []);
  const tx = {
    $queryRaw: raw,
    projectGeneralMessage: {
      create: vi.fn().mockResolvedValue({ id: messageId, content: 'Hi team' }),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue({ id: messageId, authorId: userId }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = { $transaction: vi.fn().mockImplementation(async (callback: (t: typeof tx) => Promise<unknown>) => callback(tx)) };
  return { service: new ProjectGeneralService(prisma as never, { createGeneralForRecipient: vi.fn() } as never), tx };
}
const input = { organizationId, projectId, content: ' Hi team ' };

afterEach(() => vi.unstubAllEnvs());
const fileId = '10000000-0000-4000-8000-000000000009';

describe('General attachment integration', () => {
  it('rejects attachment IDs while the feature is disabled', async () => {
    vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'false');
    const { service, tx } = setup(Role.ADMIN);
    await expect(service.create(userId, { ...input, attachmentIds: [fileId] })).rejects.toThrow('Invalid attachment selection');
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('binds an attachment-only message in the parent transaction', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'true');
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockResolvedValueOnce([{ id: projectId }]).mockResolvedValueOnce([{ role: Role.ADMIN }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    Object.assign(tx, { discussionAttachment: { updateMany } });
    await service.create(userId, { ...input, content: '', attachmentIds: [fileId] });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: fileId, uploaderId: userId }), data: expect.objectContaining({ generalMessageId: messageId, slot: 1 }) }));
  });
  it('propagates a rejected binding to abort the parent transaction', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'true');
    const { service, tx } = setup(Role.ADMIN);
    tx.$queryRaw.mockResolvedValueOnce([{ id: projectId }]).mockResolvedValueOnce([{ role: Role.ADMIN }]);
    Object.assign(tx, { discussionAttachment: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } });
    await expect(service.create(userId, { ...input, attachmentIds: [fileId] })).rejects.toThrow('Invalid attachment selection');
  });
});

describe('Project General discussion server permissions', () => {
  it('permits project members to post and trims text', async () => {
    const { service, tx } = setup();
    await service.create(userId, input);
    expect(tx.projectGeneralMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ content: 'Hi team', authorId: userId, organizationId, projectId }),
    }));
  });
  it('denies an employee who is not a project member', async () => {
    const { service, tx } = setup(Role.EMPLOYEE, false);
    await expect(service.create(userId, input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('denies reading project conversations without membership', async () => {
    const { service, tx } = setup(Role.EMPLOYEE, false);
    await expect(service.list(userId, { organizationId, projectId, first: 30 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.findMany).not.toHaveBeenCalled();
  });
  it('redacts the content of deleted messages in list results', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.projectGeneralMessage.findMany.mockResolvedValue([{
      id: messageId, createdAt: new Date('2026-12-13T12:00:00.000Z'),
      deletedAt: new Date('2026-12-13T12:01:00.000Z'), content: 'private message',
    }]);
    const result = await service.list(userId, { organizationId, projectId, first: 30 });
    expect(result.items[0]?.content).toBe('[Message removed]');
    expect(JSON.stringify(result)).not.toContain('private message');
  });
  it('rejects invalid pagination cursors', async () => {
    const { service, tx } = setup();
    await expect(service.list(userId, { organizationId, projectId, first: 30, after: '../../etc' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectGeneralMessage.findMany).not.toHaveBeenCalled();
  });
  it('denies archived project updates', async () => {
    const { service } = setup(Role.ADMIN, true, ProjectStatus.ARCHIVED);
    await expect(service.create(userId, input)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('rejects blank and control-character messages before database access', async () => {
    const { service, tx } = setup();
    await expect(service.create(userId, { ...input, content: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(userId, { ...input, content: 'Bad\u0000' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('denies an employee deleting another author message', async () => {
    const { service, tx } = setup();
    tx.projectGeneralMessage.findFirst.mockResolvedValue({ id: messageId, authorId: 'other' });
    await expect(service.remove(userId, organizationId, projectId, messageId)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectGeneralMessage.updateMany).not.toHaveBeenCalled();
  });
  it('allows a manager to moderate messages in their own project', async () => {
    const { service, tx } = setup(Role.MANAGER);
    tx.projectGeneralMessage.findFirst.mockResolvedValue({ id: messageId, authorId: 'other' });
    expect(await service.remove(userId, organizationId, projectId, messageId)).toBe(true);
    expect(tx.projectGeneralMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: messageId, organizationId, projectId, deletedAt: null }),
    }));
  });
  it('never leaks a different project message on deletion', async () => {
    const { service, tx } = setup(Role.ADMIN);
    tx.projectGeneralMessage.findFirst.mockResolvedValue(null);
    await expect(service.remove(userId, organizationId, projectId, messageId)).rejects.toThrow('not found');
    expect(tx.projectGeneralMessage.updateMany).not.toHaveBeenCalled();
  });
});
