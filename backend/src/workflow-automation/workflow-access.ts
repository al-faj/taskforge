import { ForbiddenException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';

export async function assertWorkflowManager(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  projectId: string,
  write = false,
): Promise<Role> {
  const projects = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"
    FROM "Project"
    WHERE "id" = ${projectId}
      AND "organizationId" = ${organizationId}
      AND "status" = 'ACTIVE'
    ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}
  `;

  if (projects.length !== 1) {
    throw new ForbiddenException('Workflow access denied');
  }

  const members = await tx.$queryRaw<{ role: Role }[]>`
    SELECT "role"
    FROM "OrganizationMember"
    WHERE "userId" = ${userId}
      AND "organizationId" = ${organizationId}
    FOR SHARE
  `;

  const role = members[0]?.role;

  if (role === Role.ADMIN) {
    return role;
  }

  if (role !== Role.MANAGER) {
    throw new ForbiddenException('Workflow access denied');
  }

  const projectMembers = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"
    FROM "ProjectMember"
    WHERE "userId" = ${userId}
      AND "organizationId" = ${organizationId}
      AND "projectId" = ${projectId}
    FOR SHARE
  `;

  if (projectMembers.length !== 1) {
    throw new ForbiddenException('Workflow access denied');
  }

  return role;
}
