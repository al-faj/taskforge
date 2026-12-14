import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProjectStatus, Role } from '@prisma/client';
import { CacheService } from '../cache/cache.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateProjectInput } from './dto/create-project.input.js';
import { UpdateProjectInput } from './dto/update-project.input.js';
import { containsUnsupportedControlCharacters } from '../common/validation/input-validation.js';

@Injectable()
export class ProjectsService {
  private readonly cacheTtlSeconds = 30;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  private async runWrite<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('Concurrent update detected, please retry');
      }
      throw error;
    }
  }

  private async getRole(userId: string, organizationId: string, tx?: Prisma.TransactionClient): Promise<Role> {
    // Hold the membership row against demotion/removal until the write commits.
    const member = tx
      ? (await tx.$queryRaw<{ role: Role }[]>`
          SELECT "role" FROM "OrganizationMember"
          WHERE "userId" = ${userId} AND "organizationId" = ${organizationId}
          FOR SHARE
        `)[0]
      : await this.prisma.organizationMember.findFirst({
          where: { userId, organizationId },
          select: { role: true },
        });

    if (!member) {
      throw new ForbiddenException('You are not a member of this organization');
    }

    return member.role;
  }

  private async assertAdmin(userId: string, organizationId: string, tx: Prisma.TransactionClient) {
    const role = await this.getRole(userId, organizationId, tx);

    if (role !== Role.ADMIN) {
      throw new ForbiddenException('Only organization admins can manage projects');
    }
  }

  private async assertProjectAccess(
    userId: string,
    organizationId: string,
    projectId: string,
    role: Role,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (role === Role.ADMIN) {
      return;
    }

    const membership = tx
      ? (await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "ProjectMember"
          WHERE "projectId" = ${projectId} AND "userId" = ${userId}
            AND "organizationId" = ${organizationId}
          FOR SHARE
        `)[0]
      : await this.prisma.projectMember.findFirst({
          where: { projectId, userId, organizationId },
          select: { id: true },
        });

    if (!membership) {
      throw new ForbiddenException('You must be a project member to access this project');
    }
  }

  private async findScoped(organizationId: string, projectId: string, tx?: Prisma.TransactionClient) {
    // Serialize project management writes, including archive and team changes.
    if (tx) {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Project"
        WHERE "id" = ${projectId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (locked.length !== 1) throw new NotFoundException('Project not found');
    }
    const project = await (tx ?? this.prisma).project.findFirst({
      where: { id: projectId, organizationId },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    return project;
  }

  private cleanName(name: string): string {
    const trimmed = name.trim();

    if (!trimmed) {
      throw new BadRequestException('Name cannot be empty');
    }
    if (trimmed.length > 100 || containsUnsupportedControlCharacters(trimmed)) {
      throw new BadRequestException('Project name must be 1 to 100 valid characters');
    }

    return trimmed;
  }

  private cleanDescription(description: string | null | undefined): string | null {
    if (description == null) return null;
    if (description.length > 1000 || containsUnsupportedControlCharacters(description, true)) {
      throw new BadRequestException('Project description must be 1000 valid characters or fewer');
    }
    return description.trim() || null;
  }

  private async invalidateOrganizationProjects(
    organizationId: string,
  ): Promise<void> {
    await this.cache.incrementOrganizationVersion(organizationId);
  }

  async create(userId: string, input: CreateProjectInput) {
    const project = await this.runWrite(async (tx) => {
      await this.assertAdmin(userId, input.organizationId, tx);
      return tx.project.create({
        data: {
          organizationId: input.organizationId,
          name: this.cleanName(input.name),
          description: this.cleanDescription(input.description),
          createdById: userId,
        },
      });
    });
    await this.invalidateOrganizationProjects(input.organizationId);
    return project;
  }

  async list(userId: string, organizationId: string, includeArchived = false) {
    const role = await this.getRole(userId, organizationId);

    const statusFilter = includeArchived
      ? {}
      : { status: ProjectStatus.ACTIVE };

    // Restricted roles are always filtered by project membership in the DB.
    // Do not reuse the organization-wide Redis list for these callers.
    if (role !== Role.ADMIN) {
      return this.prisma.project.findMany({
        where: {
          organizationId,
          ...statusFilter,
          members: {
            some: {
              userId,
              organizationId,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    const version =
      await this.cache.getOrganizationVersion(organizationId);

    // Redis unavailable: safely fall back to the database.
    if (version === null) {
      return this.prisma.project.findMany({
        where: { organizationId, ...statusFilter },
        orderBy: { createdAt: 'desc' },
      });
    }

    const cacheKey =
      `taskforge:projects:v1:org:${organizationId}` +
      `:version:${version}:archived:${includeArchived}`;

    type ProjectList = Awaited<
      ReturnType<PrismaService['project']['findMany']>
    >;

    const cached = await this.cache.getJson<ProjectList>(cacheKey);

    if (Array.isArray(cached)) {
      // JSON serialization converts Prisma Date objects into strings.
      // Restore their runtime types before GraphQL serialization.
      const parseDate = (value: unknown): Date | null => {
        if (!(value instanceof Date) && typeof value !== 'string') {
          return null;
        }

        const date = value instanceof Date ? value : new Date(value);

        return Number.isFinite(date.getTime()) ? date : null;
      };

      const hydrated = cached.map((project) => {
        if (!project || project.organizationId !== organizationId) {
          return null;
        }

        const createdAt = parseDate(project.createdAt);
        const updatedAt = parseDate(project.updatedAt);

        if (!createdAt || !updatedAt) return null;

        return { ...project, createdAt, updatedAt };
      });

      if (hydrated.every((project) => project !== null)) {
        return hydrated;
      }

      // Invalid cache entries must fall back to the database.
    }

    const projects = await this.prisma.project.findMany({
      where: { organizationId, ...statusFilter },
      orderBy: { createdAt: 'desc' },
    });

    await this.cache.setJson(
      cacheKey,
      projects,
      this.cacheTtlSeconds,
    );

    return projects;
  }

  async get(userId: string, organizationId: string, projectId: string) {
    const role = await this.getRole(userId, organizationId);
    const project = await this.findScoped(organizationId, projectId);
    await this.assertProjectAccess(userId, organizationId, projectId, role);
    return project;
  }

  async update(userId: string, input: UpdateProjectInput) {
    const { organizationId, projectId } = input;
    const updated = await this.runWrite(async (tx) => {
      const role = await this.getRole(userId, organizationId, tx);
      if (role === Role.EMPLOYEE) throw new ForbiddenException('Insufficient role');
      const data: Prisma.ProjectUpdateInput = {};
      if (input.name !== undefined) data.name = this.cleanName(input.name);
      if (input.description !== undefined) data.description = this.cleanDescription(input.description);
      if (Object.keys(data).length === 0) throw new BadRequestException('Nothing to update');
      const project = await this.findScoped(organizationId, projectId, tx);
      await this.assertProjectAccess(userId, organizationId, projectId, role, tx);
      if (project.status === ProjectStatus.ARCHIVED) {
        throw new BadRequestException('Archived projects cannot be updated');
      }
      return tx.project.update({
        where: { id_organizationId: { id: projectId, organizationId } },
        data,
      });
    });
    await this.invalidateOrganizationProjects(organizationId);
    return updated;
  }

  async archive(userId: string, organizationId: string, projectId: string) {
    const result = await this.runWrite(async (tx) => {
      const role = await this.getRole(userId, organizationId, tx);
      if (role === Role.EMPLOYEE) throw new ForbiddenException('Insufficient role');
      const project = await this.findScoped(organizationId, projectId, tx);
      await this.assertProjectAccess(userId, organizationId, projectId, role, tx);
      if (project.status === ProjectStatus.ARCHIVED) return { project, changed: false };
      const archived = await tx.project.update({
        where: { id_organizationId: { id: projectId, organizationId } },
        data: { status: ProjectStatus.ARCHIVED },
      });
      return { project: archived, changed: true };
    });
    if (result.changed) await this.invalidateOrganizationProjects(organizationId);
    return result.project;
  }

  async listMembers(
    userId: string,
    organizationId: string,
    projectId: string,
  ) {
    const role = await this.getRole(userId, organizationId);
    await this.findScoped(organizationId, projectId);
    await this.assertProjectAccess(userId, organizationId, projectId, role);

    const members = await this.prisma.projectMember.findMany({
      where: { projectId, organizationId },
      include: {
        orgMember: {
          include: {
            user: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return members.map((m) => ({
      ...m,
      user: m.orgMember.user,
    }));
  }

  async addMember(
    callerId: string,
    organizationId: string,
    projectId: string,
    targetUserId: string,
  ) {
    return this.runWrite(async (tx) => {
      const role = await this.getRole(callerId, organizationId, tx);
      if (role === Role.EMPLOYEE) throw new ForbiddenException('Insufficient role');

      const project = await this.findScoped(organizationId, projectId, tx);
      await this.assertProjectAccess(callerId, organizationId, projectId, role, tx);
      if (project.status === ProjectStatus.ARCHIVED) {
        throw new BadRequestException('Archived projects cannot be updated');
      }

      const targetRows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "OrganizationMember"
        WHERE "userId" = ${targetUserId} AND "organizationId" = ${organizationId}
        FOR SHARE
      `;
      if (targetRows.length !== 1) throw new NotFoundException('Member not found');

      const orgMember = await tx.organizationMember.findUnique({
        where: {
          userId_organizationId: {
            userId: targetUserId,
            organizationId,
          },
        },
        include: { user: true },
      });

      if (!orgMember) {
        throw new NotFoundException('Member not found');
      }
      if (role === Role.MANAGER && orgMember.role !== Role.EMPLOYEE) {
        throw new ForbiddenException('Managers can add or remove only employees from project teams');
      }

      const existing = await tx.projectMember.findUnique({
        where: {
          projectId_userId: {
            projectId,
            userId: targetUserId,
          },
        },
      });

      if (existing) {
        throw new ConflictException('This user is already a member');
      }

      const created = await tx.projectMember.create({
        data: {
          projectId,
          userId: targetUserId,
          organizationId,
        },
        include: {
          orgMember: {
            include: {
              user: true,
            },
          },
        },
      });

      return {
        ...created,
        user: created.orgMember.user,
      };
    });
  }

  async removeMember(
    callerId: string,
    organizationId: string,
    projectId: string,
    targetUserId: string,
  ): Promise<boolean> {
    return this.runWrite(async (tx) => {
      const role = await this.getRole(callerId, organizationId, tx);
      if (role === Role.EMPLOYEE) throw new ForbiddenException('Insufficient role');

      const project = await this.findScoped(organizationId, projectId, tx);
      await this.assertProjectAccess(callerId, organizationId, projectId, role, tx);
      if (project.status === ProjectStatus.ARCHIVED) {
        throw new BadRequestException('Archived projects cannot be updated');
      }

      const existing = await tx.projectMember.findUnique({
        where: {
          projectId_userId: {
            projectId,
            userId: targetUserId,
          },
        },
      });

      if (!existing) {
        throw new NotFoundException('Member not found');
      }
      if (role === Role.MANAGER) {
        const targetRows = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "OrganizationMember"
          WHERE "userId" = ${targetUserId} AND "organizationId" = ${organizationId}
          FOR SHARE
        `;
        if (targetRows.length !== 1) throw new ForbiddenException('Managers can add or remove only employees from project teams');
        const target = await tx.organizationMember.findUnique({
          where: { userId_organizationId: { userId: targetUserId, organizationId } },
          select: { role: true },
        });
        if (target?.role !== Role.EMPLOYEE) {
          throw new ForbiddenException('Managers can add or remove only employees from project teams');
        }
      }

      const assignedTasks = await tx.task.count({
        where: { projectId, organizationId, assigneeId: targetUserId },
      });
      if (assignedTasks > 0) {
        throw new ConflictException('Reassign tasks before removing this project member');
      }

      await tx.projectMember.delete({
        where: { projectId_userId: { projectId, userId: targetUserId } },
      });

      return true;
    });
  }
}
