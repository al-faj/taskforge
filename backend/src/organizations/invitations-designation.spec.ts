import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { Prisma, Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { EmailService } from '../email/email.service.js';
import { InvitationsService } from './invitations.service.js';

const ORG = 'org-1';
const USER = 'user-1';
const EMAIL = 'employee@example.invalid';

function setup() {
  const transaction = vi.fn();
  const prisma = {
    $transaction: transaction,
    $queryRaw: vi.fn().mockResolvedValue([{ role: Role.ADMIN }]),
    organizationMember: {
      findUnique: vi.fn().mockResolvedValue({ role: Role.ADMIN }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    organizationInvitation: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: 'invitation-1',
        email: EMAIL,
        role: Role.EMPLOYEE,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    },
    organization: {
      findUnique: vi.fn().mockResolvedValue({ name: 'QA Workspace' }),
    },
  };

  transaction.mockImplementation((fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));

  const email = {
    send: vi.fn().mockResolvedValue(undefined),
  };

  const config = new ConfigService({
    NODE_ENV: 'test',
    FRONTEND_URL: 'https://taskforge.example.invalid',
  });

  const service = new InvitationsService(
    prisma as unknown as PrismaService,
    config,
    email as unknown as EmailService,
  );

  return { service, prisma, email };
}

describe('invitation member designation', () => {
  it('persists a normalized designation when creating an invitation', async () => {
    const { service, prisma } = setup();

    await service.inviteMember(USER, {
      organizationId: ORG,
      email: EMAIL,
      role: Role.EMPLOYEE,
      designation: '  Frontend Engineer  ',
    });

    expect(prisma.organizationInvitation.create)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG,
          role: Role.EMPLOYEE,
          designation: 'Frontend Engineer',
        }),
      }));
  });

  it('keeps designation optional for existing invitation clients', async () => {
    const { service, prisma } = setup();

    await service.inviteMember(USER, {
      organizationId: ORG,
      email: EMAIL,
      role: Role.EMPLOYEE,
    });

    const args = prisma.organizationInvitation.create.mock.calls[0][0];

    expect(args.data).not.toHaveProperty('designation');
  });

  it.each(['AI/ML Engineer', null])(
    'preserves the invitation designation during acceptance: %s',
    async (designation) => {
      const { service } = setup();

      const tx = {
        organizationInvitation: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'invitation-1',
            organizationId: ORG,
            email: EMAIL,
            role: Role.EMPLOYEE,
            designation,
            expiresAt: new Date(Date.now() + 60_000),
            acceptedAt: null,
          }),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        organizationMember: {
          create: vi.fn().mockResolvedValue({ id: 'member-1' }),
        },
        organization: {
          findUniqueOrThrow: vi.fn().mockResolvedValue({ id: ORG }),
        },
      };

      await service.acceptInvitationInTransaction(
        tx as unknown as Prisma.TransactionClient,
        USER,
        EMAIL,
        'synthetic-invitation-token',
      );

      expect(tx.organizationMember.create).toHaveBeenCalledWith({
        data: {
          userId: USER,
          organizationId: ORG,
          role: Role.EMPLOYEE,
          ...(designation !== null ? { designation } : {}),
        },
      });
    },
  );
});
