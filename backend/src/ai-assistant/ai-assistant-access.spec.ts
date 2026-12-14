import { describe, expect, it, vi } from 'vitest';
import { ProjectStatus, Role } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { assertAiAssistantAccess } from './ai-assistant-access.js';

function setup(
  role: Role | null,
  projectMember = true,
  status = ProjectStatus.ACTIVE,
  projectExists = true,
) {
  const query = vi.fn()
    .mockResolvedValueOnce(projectExists ? [{ status }] : [])
    .mockResolvedValueOnce(role ? [{ role }] : [])
    .mockResolvedValueOnce(projectMember ? [{ id: 'member' }] : []);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return {
    query,
    check: () => assertAiAssistantAccess(
      tx, 'user-1', 'org-1', 'project-1',
    ),
  };
}

describe('AI assistant authorization', () => {
  it('allows organization admin', async () => {
    const { check } = setup(Role.ADMIN, false);
    await expect(check()).resolves.toBe(Role.ADMIN);
  });

  it.each([Role.MANAGER, Role.EMPLOYEE])(
    'allows authorized project member %s',
    async (role) => {
      const { check } = setup(role);
      await expect(check()).resolves.toBe(role);
    },
  );

  it.each([Role.MANAGER, Role.EMPLOYEE])(
    'rejects unauthorized project member %s',
    async (role) => {
      const { check } = setup(role, false);
      await expect(check()).rejects.toThrow('access denied');
    },
  );

  it('rejects non-organization member', async () => {
    const { check } = setup(null);
    await expect(check()).rejects.toThrow('access denied');
  });

  it('rejects archived projects', async () => {
    const { check } = setup(
      Role.ADMIN, true, ProjectStatus.ARCHIVED,
    );
    await expect(check()).rejects.toThrow('access denied');
  });

  it('rejects missing or cross-tenant project', async () => {
    const { check, query } = setup(
      Role.ADMIN, true, ProjectStatus.ACTIVE, false,
    );
    await expect(check()).rejects.toThrow('access denied');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
