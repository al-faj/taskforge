import { ForbiddenException } from '@nestjs/common';
import { Prisma, ProjectStatus, Role } from '@prisma/client';

export async function assertAiAssistantAccess(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  projectId: string,
): Promise<Role> {
  const denied = () =>
    new ForbiddenException('AI assistant project access denied');

  const projects = await tx.$queryRaw<{ status: ProjectStatus }[]>`
    SELECT "status"
    FROM "Project"
    WHERE "id" = ${projectId}
      AND "organizationId" = ${organizationId}
    FOR SHARE
  `;

  if (
    projects.length !== 1 ||
    projects[0]!.status !== ProjectStatus.ACTIVE
  ) {
    throw denied();
  }

  const members = await tx.$queryRaw<{ role: Role }[]>`
    SELECT "role"
    FROM "OrganizationMember"
    WHERE "userId" = ${userId}
      AND "organizationId" = ${organizationId}
    FOR SHARE
  `;

  if (members.length !== 1) throw denied();

  const role = members[0]!.role;

  if (role === Role.ADMIN) return role;

  if (role !== Role.MANAGER && role !== Role.EMPLOYEE) {
    throw denied();
  }

  const projectMembers = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"
    FROM "ProjectMember"
    WHERE "projectId" = ${projectId}
      AND "organizationId" = ${organizationId}
      AND "userId" = ${userId}
    FOR SHARE
  `;

  if (projectMembers.length !== 1) throw denied();

  return role;
}
