import { describe, expect, it, vi } from 'vitest';
import { NotificationType, Role } from '@prisma/client';
import { NotificationsService } from './notifications.service.js';

const org='00000000-0000-4000-8000-000000000001';
const proj='00000000-0000-4000-8000-000000000002';
const recipient='00000000-0000-4000-8000-000000000003';
const msg='00000000-0000-4000-8000-000000000004';
function setup(role: Role | null = Role.EMPLOYEE, projectMember = true) {
  const tx = {
    organizationMember: { findUnique: vi.fn().mockResolvedValue(role ? { role } : null) },
    projectMember: { findUnique: vi.fn().mockResolvedValue(projectMember ? { id: 'membership' } : null) },
    notification: { create: vi.fn().mockResolvedValue({ id: 'notification' }) },
  };
  const prisma = {
    organizationMember: { findUnique: vi.fn().mockResolvedValue(role ? { role } : null) },
    notification: { findMany: vi.fn().mockResolvedValue([]) },
  };
  return { tx, prisma, service: new NotificationsService(prisma as never) };
}
describe('General discussion notification safety', () => {
  it('creates a linked project notification for a current member', async () => {
    const { tx, service } = setup();
    await service.createGeneralForRecipient(tx as never, { organizationId: org, projectId: proj,
      recipientId: recipient, messageId: msg, type: NotificationType.PROJECT_GENERAL_MENTION, message:'Mentioned in # General' });
    expect(tx.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      taskId: null, projectId: proj, generalMessageId: msg, recipientId: recipient,
    }) });
  });
  it('does not notify revoked organization members', async () => {
    const { tx, service } = setup(null);
    await service.createGeneralForRecipient(tx as never, { organizationId:org, projectId:proj,
      recipientId:recipient, messageId:msg, type:NotificationType.PROJECT_GENERAL_REPLY, message:'Reply' });
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
  it('does not notify employees removed from the project', async () => {
    const { tx, service } = setup(Role.EMPLOYEE, false);
    await service.createGeneralForRecipient(tx as never, { organizationId:org, projectId:proj,
      recipientId:recipient, messageId:msg, type:NotificationType.PROJECT_GENERAL_REPLY, message:'Reply' });
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
  it('allows current organization admins to receive replies', async () => {
    const { tx, service } = setup(Role.ADMIN, false);
    await service.createGeneralForRecipient(tx as never, { organizationId:org, projectId:proj,
      recipientId:recipient, messageId:msg, type:NotificationType.PROJECT_GENERAL_REPLY, message:'Reply' });
    expect(tx.notification.create).toHaveBeenCalledOnce();
  });
  it('filters read list by live message and project membership', async () => {
    const { service, prisma } = setup();
    await service.findDiscussionNotifications(recipient, { organizationId:org, first:20 });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(expect.objectContaining({ where:expect.objectContaining({
      taskId:null, recipientId:recipient, generalMessage:expect.objectContaining({ deletedAt:null,
        project:expect.objectContaining({ members: { some:{userId:recipient,organizationId:org} } }),
      }),
    }) }));
  });
});
