import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProjectStatus, Role } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

type PlannerClient = PrismaService | Prisma.TransactionClient;

export async function assertAiPlanningAccess(
  client: PlannerClient,
  userId: string,
  organizationId: string,
  projectId: string,
): Promise<void> {
  const membership = await client.organizationMember.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { role: true },
  });
  if (!membership) {
    throw new ForbiddenException('You are not a member of this organization');
  }
  if (membership.role === Role.EMPLOYEE) {
    throw new ForbiddenException('Only admins and project managers can use AI planning');
  }

  const project = await client.project.findUnique({
    where: { id_organizationId: { id: projectId, organizationId } },
    select: { id: true, status: true },
  });
  if (!project) throw new NotFoundException('Project not found');
  if (project.status === ProjectStatus.ARCHIVED) {
    throw new ForbiddenException('AI planning is unavailable for archived projects');
  }

  if (membership.role === Role.MANAGER) {
    const projectMember = await client.projectMember.findFirst({
      where: { projectId, organizationId, userId },
      select: { id: true },
    });
    if (!projectMember) {
      throw new ForbiddenException('You must be a project member to use AI planning');
    }
  }
}

export async function assertLockedAiPlanningAccess(
  tx: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
  projectId: string,
): Promise<void> {
  // All planner writers use this order: project, organization membership,
  // project membership, draft, job, and finally quota buckets.
  const projects = await tx.$queryRaw<{ id: string; status: ProjectStatus }[]>`
    SELECT "id", "status" FROM "Project"
    WHERE "id" = ${projectId} AND "organizationId" = ${organizationId}
    FOR UPDATE
  `;
  if (projects.length !== 1) throw new NotFoundException('Project not found');
  if (projects[0]!.status === ProjectStatus.ARCHIVED) {
    throw new ForbiddenException('AI planning is unavailable for archived projects');
  }

  const memberships = await tx.$queryRaw<{ role: Role }[]>`
    SELECT "role" FROM "OrganizationMember"
    WHERE "userId" = ${userId} AND "organizationId" = ${organizationId}
    FOR SHARE
  `;
  const membership = memberships[0];
  if (!membership) {
    throw new ForbiddenException('You are not a member of this organization');
  }
  if (membership.role === Role.EMPLOYEE) {
    throw new ForbiddenException('Only admins and project managers can use AI planning');
  }

  if (membership.role === Role.MANAGER) {
    const projectMemberships = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "ProjectMember"
      WHERE "projectId" = ${projectId}
        AND "organizationId" = ${organizationId}
        AND "userId" = ${userId}
      FOR SHARE
    `;
    if (projectMemberships.length !== 1) {
      throw new ForbiddenException('You must be a project member to use AI planning');
    }
  }
}
