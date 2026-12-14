import { NotificationType, Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { NotificationsService } from './notifications.service.js';

const ORG = '20000000-0000-4000-8000-000000000001';
const PROJECT = '20000000-0000-4000-8000-000000000002';
const ANNOUNCEMENT = '20000000-0000-4000-8000-000000000003';
const AUTHOR = '20000000-0000-4000-8000-000000000004';
const RECIPIENT = '20000000-0000-4000-8000-000000000005';

describe('Announcement notifications', () => {
  it('uses locked, set-based, self-suppressing and conflict-safe fan-out', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ count: 1n }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    };
    const service = new NotificationsService({} as never);
    await service.createAnnouncementFanout(tx as never, {
      organizationId: ORG, projectId: PROJECT, announcementId: ANNOUNCEMENT, authorId: AUTHOR,
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const lockSql = tx.$queryRaw.mock.calls.map(call => call[0].join(' ')).join(' ');
    expect(lockSql).toContain('FOR SHARE');
    const insertSql = tx.$executeRaw.mock.calls[0]![0].join(' ');
    expect(insertSql).toContain('PROJECT_ANNOUNCEMENT');
    expect(insertSql).toContain('recipients."userId" <>');
    expect(insertSql).toContain('ON CONFLICT ("announcementId", "recipientId") DO NOTHING');
    expect(insertSql).not.toContain('title');
    expect(insertSql).not.toContain('body');
  });

  it('revalidates current project access and hides deleted announcement previews in Inbox', async () => {
    const prisma = {
      organizationMember: { findUnique: vi.fn().mockResolvedValue({ role: Role.EMPLOYEE }) },
      notification: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new NotificationsService(prisma as never);
    await service.findMyNotifications(RECIPIENT, { organizationId: ORG, first: 20 });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        recipientId: RECIPIENT,
        organizationId: ORG,
        AND: expect.arrayContaining([
          expect.objectContaining({
            OR: expect.arrayContaining([
              expect.objectContaining({
                announcementId: { not: null },
                announcement: {
                  deletedAt: null,
                  project: {
                    organizationId: ORG,
                    status: 'ACTIVE',
                    members: { some: { userId: RECIPIENT, organizationId: ORG } },
                  },
                },
              }),
            ]),
          }),
        ]),
      }),
    }));
  });

  it('keeps General mention/reply visibility alongside the typed announcement type', () => {
    expect(NotificationType.PROJECT_GENERAL_MENTION).toBe('PROJECT_GENERAL_MENTION');
    expect(NotificationType.PROJECT_GENERAL_REPLY).toBe('PROJECT_GENERAL_REPLY');
    expect(NotificationType.PROJECT_ANNOUNCEMENT).toBe('PROJECT_ANNOUNCEMENT');
  });
});
