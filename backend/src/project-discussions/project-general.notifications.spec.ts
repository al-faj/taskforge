import { describe, expect, it, vi } from 'vitest';
import { NotificationType, ProjectStatus, Role } from '@prisma/client';
import { ProjectGeneralService } from './project-general.service.js';

const organizationId = '10000000-0000-4000-8000-000000000001';
const projectId = '10000000-0000-4000-8000-000000000002';
const author = '10000000-0000-4000-8000-000000000003';
const parentAuthor = '10000000-0000-4000-8000-000000000004';
const messageId = '10000000-0000-4000-8000-000000000005';
const parentId = '10000000-0000-4000-8000-000000000006';
function setup() {
  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }])
      .mockResolvedValueOnce([{ role: Role.ADMIN }])
      .mockResolvedValueOnce([{ id: parentId, authorId: parentAuthor }]),
    projectMember: { findMany: vi.fn().mockResolvedValue([{ userId: parentAuthor,
      orgMember: { user: { name: 'Team Member' } } }]) },
    projectGeneralMessage: { create: vi.fn().mockResolvedValue({ id: messageId, author: { id: author, name: 'Poster' } }) },
  };
  const prisma = { $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(tx)) };
  const notify = { createGeneralForRecipient: vi.fn().mockResolvedValue({ id:'notification' }) };
  return { service: new ProjectGeneralService(prisma as never, notify as never), tx, notify };
}
describe('General message notifications in write transaction', () => {
  it('notifies a parent author once when also mentioned, prioritizing the mention', async () => {
    const { service, notify } = setup();
    await service.create(author, { organizationId, projectId, parentId,
      content: '@Team Member can you review?', mentionedUserIds: [parentAuthor] });
    expect(notify.createGeneralForRecipient).toHaveBeenCalledOnce();
    expect(notify.createGeneralForRecipient).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      recipientId: parentAuthor, type: NotificationType.PROJECT_GENERAL_MENTION, messageId,
    }));
  });
  it('sends a reply alert to the parent author without a mention', async () => {
    const { service, notify } = setup();
    await service.create(author, { organizationId, projectId, parentId,
      content: 'This works now', mentionedUserIds: [] });
    expect(notify.createGeneralForRecipient).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      recipientId: parentAuthor, type: NotificationType.PROJECT_GENERAL_REPLY,
    }));
  });
  it('does not send a self-notification', async () => {
    const { service, notify, tx } = setup();
    tx.$queryRaw.mockReset()
      .mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }])
      .mockResolvedValueOnce([{ role: Role.ADMIN }])
      .mockResolvedValueOnce([{ id: parentId, authorId: author }]);
    await service.create(author, { organizationId, projectId, parentId,
      content: 'I reply to my own post', mentionedUserIds: [] });
    expect(notify.createGeneralForRecipient).not.toHaveBeenCalled();
  });
});
