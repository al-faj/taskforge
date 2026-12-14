import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MemberManagementService } from './member-management.service.js';
import { normalizeDesignation } from './member-designation.js';
import { MEMBER_SELECT } from './organizations.service.js';

const ORG = 'org-1';
const ADMIN = 'admin-1';
const EMPLOYEE = 'employee-1';

function setup(role: Role | null = Role.ADMIN, exists = true) {
  const tx = {
    organizationMember: {
      findUnique: vi.fn()
        .mockResolvedValueOnce(role ? { role } : null)
        .mockResolvedValueOnce(exists ? { id: 'member-1' } : null),
      update: vi.fn().mockResolvedValue({
        id: 'member-1',
        role: Role.EMPLOYEE,
        designation: 'Frontend Engineer',
      }),
    },
  };

  const prisma = {
    $transaction: vi.fn().mockImplementation(
      (fn: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        fn(tx as unknown as Prisma.TransactionClient),
    ),
  };

  const service = new MemberManagementService(
    prisma as unknown as PrismaService,
  );

  return { service, prisma, tx };
}

describe('member designation validation', () => {
  it('trims custom job titles', () => {
    expect(normalizeDesignation('  AI/ML Engineer  '))
      .toBe('AI/ML Engineer');
  });

  it('supports multilingual designations', () => {
    expect(normalizeDesignation('Développeur logiciel'))
      .toBe('Développeur logiciel');
  });

  it('allows clearing an existing designation', () => {
    expect(normalizeDesignation(null)).toBeNull();
    expect(normalizeDesignation('   ')).toBeNull();
  });

  it('enforces the 100-character limit', () => {
    expect(normalizeDesignation('a'.repeat(100))).toHaveLength(100);

    expect(() => normalizeDesignation('a'.repeat(101)))
      .toThrow(BadRequestException);
  });

  it.each([undefined, 123, {}, [], true])(
    'rejects invalid input types',
    (value) => {
      expect(() => normalizeDesignation(value))
        .toThrow(BadRequestException);
    },
  );

  it.each(['Lead\nEngineer', 'Lead\u0000Engineer', 'Lead\u202eEngineer'])(
    'rejects unsupported control characters',
    (value) => {
      expect(() => normalizeDesignation(value))
        .toThrow(BadRequestException);
    },
  );
});

describe('organization member designation authorization', () => {
  it('allows an admin to update only the designation', async () => {
    const { service, prisma, tx } = setup();

    await service.updateDesignation(ADMIN, {
      organizationId: ORG,
      userId: EMPLOYEE,
      designation: '  Frontend Engineer  ',
    });

    expect(tx.organizationMember.update).toHaveBeenCalledWith({
      where: {
        userId_organizationId: {
          userId: EMPLOYEE,
          organizationId: ORG,
        },
      },
      data: { designation: 'Frontend Engineer' },
      select: MEMBER_SELECT,
    });

    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  });

  it.each([Role.MANAGER, Role.EMPLOYEE, null])(
    'rejects unauthorized callers',
    async (role) => {
      const { service, tx } = setup(role);

      await expect(service.updateDesignation('caller', {
        organizationId: ORG,
        userId: EMPLOYEE,
        designation: 'Engineering Lead',
      })).rejects.toBeInstanceOf(ForbiddenException);

      expect(tx.organizationMember.update).not.toHaveBeenCalled();
    },
  );

  it('rejects targets outside the selected organization', async () => {
    const { service, tx } = setup(Role.ADMIN, false);

    await expect(service.updateDesignation(ADMIN, {
      organizationId: ORG,
      userId: 'other-organization-user',
      designation: 'Engineer',
    })).rejects.toBeInstanceOf(NotFoundException);

    expect(tx.organizationMember.update).not.toHaveBeenCalled();
  });

  it('allows an admin to clear a designation', async () => {
    const { service, tx } = setup();

    await service.updateDesignation(ADMIN, {
      organizationId: ORG,
      userId: EMPLOYEE,
      designation: null,
    });

    expect(tx.organizationMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { designation: null },
      }),
    );
  });

  it('rejects invalid designations before updating the database', async () => {
    const { service, tx } = setup();

    await expect(service.updateDesignation(ADMIN, {
      organizationId: ORG,
      userId: EMPLOYEE,
      designation: 'x'.repeat(101),
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(tx.organizationMember.update).not.toHaveBeenCalled();
  });
});
