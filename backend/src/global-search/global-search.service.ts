import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  Prisma,
  ProjectStatus,
  Role,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { GlobalSearchInput } from './global-search.input.js';
import type {
  GlobalSearchHit,
  GlobalSearchPage,
  GlobalSearchResult,
} from './global-search.entity.js';

function paginate(
  items: GlobalSearchHit[],
  limit: number,
  offset: number,
): GlobalSearchPage {
  return {
    items: items.slice(0, limit),
    hasMore: items.length > limit && offset + limit <= 1000,
  };
}

@Injectable()
export class GlobalSearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(
    userId: string,
    input: GlobalSearchInput,
  ): Promise<GlobalSearchResult> {
    const organizationId = input.organizationId;
    const search = input.search.trim();
    const limit = input.limit ?? 10;
    const offset = input.offset ?? 0;

    if (
      search.length < 2 ||
      search.length > 100 ||
      /[\p{Cc}\p{Cf}]/u.test(search) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 20 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 1000
    ) {
      throw new BadRequestException('Invalid search input');
    }

    // Treat SQL LIKE wildcard characters literally.
    // Prisma parameterizes the database query.
    const literalSearch = search.replace(
      /[\\%_]/g,
      character => '\\' + character,
    );

    const match = {
      contains: literalSearch,
      mode: 'insensitive' as const,
    };

    return this.prisma.$transaction(async tx => {
      const membership =
        await tx.organizationMember.findUnique({
          where: {
            userId_organizationId: {
              userId,
              organizationId,
            },
          },
          select: { role: true },
        });

      if (!membership) {
        throw new ForbiddenException(
          'Organization access denied',
        );
      }

      const isAdmin = membership.role === Role.ADMIN;

      const projectScope: Prisma.ProjectWhereInput = {
        organizationId,
        status: ProjectStatus.ACTIVE,
        ...(!isAdmin && {
          members: {
            some: {
              userId,
              organizationId,
            },
          },
        }),
      };

      const memberScope: Prisma.OrganizationMemberWhereInput = {
        organizationId,
        ...(!isAdmin && {
          projectMemberships: {
            some: {
              organizationId,
              project: {
                is: projectScope,
              },
            },
          },
        }),
      };

      const [projects, tasks, members] = await Promise.all([
        tx.project.findMany({
          where: {
            ...projectScope,
            name: match,
          },
          select: {
            id: true,
            name: true,
          },
          orderBy: [
            { name: 'asc' },
            { id: 'asc' },
          ],
          take: limit + 1,
          skip: offset,
        }),

        tx.task.findMany({
          where: {
            organizationId,
            deletedAt: null,
            title: match,
            project: {
              is: projectScope,
            },
          },
          select: {
            id: true,
            title: true,
            projectId: true,
          },
          orderBy: [
            { title: 'asc' },
            { id: 'asc' },
          ],
          take: limit + 1,
          skip: offset,
        }),

        tx.organizationMember.findMany({
          where: {
            ...memberScope,
            user: {
              is: {
                name: match,
              },
            },
          },
          select: {
            userId: true,
            user: {
              select: {
                name: true,
              },
            },
          },
          orderBy: [
            { user: { name: 'asc' } },
            { userId: 'asc' },
          ],
          take: limit + 1,
          skip: offset,
        }),
      ]);

      return {
        organizationId,

        projects: paginate(
          projects.map(project => ({
            id: project.id,
            label: project.name,
            projectId: project.id,
          })),
          limit,
          offset,
        ),

        tasks: paginate(
          tasks.map(task => ({
            id: task.id,
            label: task.title,
            projectId: task.projectId,
          })),
          limit,
          offset,
        ),

        members: paginate(
          members.map(member => ({
            id: member.userId,
            label: member.user.name,
            projectId: null,
          })),
          limit,
          offset,
        ),
      };
    }, {
      isolationLevel:
        Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }
}
