import { calculateBurndown } from './sprint-analytics.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ProjectStatus,
  Role,
  SprintStatus,
  TaskStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  SprintDetailsInput,
  SprintRefInput,
  SprintScopeInput,
  SprintTaskInput,
  SprintUpdateInput,
  SprintWorkspaceInput,
} from './dto/sprint.input.js';
import type {
  SprintBoardTask,
  SprintWorkspace,
} from './entities/sprint.entity.js';

const PAGE_SIZE = 30;
const MAX_SPRINT_TASKS = 500;
const MAX_BACKLOG_TASKS = 2000;

const sprintSelect = {
  id: true,
  name: true,
  goal: true,
  status: true,
  startDate: true,
  endDate: true,
  startedAt: true,
  completedAt: true,
  baselineTaskCount: true,
  updatedAt: true,
} satisfies Prisma.SprintSelect;

@Injectable()
export class SprintsService {
  constructor(private readonly prisma: PrismaService) {}

  private scope(input: SprintScopeInput) {
    return {
      organizationId: input.organizationId,
      projectId: input.projectId,
    };
  }

  private async access(
    tx: Prisma.TransactionClient,
    userId: string,
    input: SprintScopeInput,
    write = false,
  ) {
    const membership = await tx.organizationMember.findUnique({
      where: {
        userId_organizationId: {
          userId,
          organizationId: input.organizationId,
        },
      },
      select: { role: true },
    });

    if (!membership) {
      throw new ForbiddenException(
        'You are not a member of this organization',
      );
    }

    const manager =
      membership.role === Role.ADMIN ||
      membership.role === Role.MANAGER;

    if (write && !manager) {
      throw new ForbiddenException('Insufficient role');
    }

    const project = await tx.project.findUnique({
      where: {
        id_organizationId: {
          id: input.projectId,
          organizationId: input.organizationId,
        },
      },
      select: { id: true, status: true },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (membership.role !== Role.ADMIN) {
      const member = await tx.projectMember.findFirst({
        where: {
          ...this.scope(input),
          userId,
        },
        select: { id: true },
      });

      if (!member) {
        throw new ForbiddenException('Insufficient role');
      }
    }

    if (write) {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "Project"
        WHERE id = ${input.projectId}
          AND "organizationId" = ${input.organizationId}
        FOR UPDATE
      `;

      if (!locked.length) {
        throw new NotFoundException('Project not found');
      }

      if (project.status === ProjectStatus.ARCHIVED) {
        throw new ForbiddenException(
          'Cannot modify sprints in an archived project',
        );
      }
    }

    return {
      canManage: manager && project.status !== ProjectStatus.ARCHIVED,
    };
  }

  private async write<T>(
    userId: string,
    input: SprintScopeInput,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async tx => {
          await this.access(tx, userId, input, true);
          return operation(tx);
        }, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2034' && attempt < 2) {
            continue;
          }

          if (['P2034', 'P2002', 'P2025'].includes(error.code)) {
            throw new ConflictException(
              'Concurrent update detected, please retry',
            );
          }
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Concurrent update detected, please retry',
    );
  }

  private async findSprint(
    tx: Prisma.TransactionClient,
    input: SprintRefInput,
  ) {
    const sprint = await tx.sprint.findFirst({
      where: {
        id: input.sprintId,
        ...this.scope(input),
      },
      select: sprintSelect,
    });

    if (!sprint) {
      throw new NotFoundException('Sprint not found');
    }

    return sprint;
  }

  private validateDetails(input: SprintDetailsInput) {
    if (typeof input.name !== 'string') {
      throw new BadRequestException('Invalid sprint details');
    }

    const name = input.name.trim();
    const goal = input.goal?.trim() || null;

    const invalidText = (value: string, multiline = false) =>
      Array.from(value).some(character => {
        const code = character.charCodeAt(0);

        return (
          (code < 32 &&
            !(multiline && [9, 10, 13].includes(code))) ||
          (code >= 127 && code <= 159)
        );
      });

    if (
      !name ||
      name.length > 120 ||
      invalidText(name) ||
      (goal !== null &&
        (goal.length > 2000 || invalidText(goal, true)))
    ) {
      throw new BadRequestException('Invalid sprint details');
    }

    if (
      !(input.startDate instanceof Date) ||
      !(input.endDate instanceof Date) ||
      !Number.isFinite(input.startDate.getTime()) ||
      !Number.isFinite(input.endDate.getTime()) ||
      input.startDate >= input.endDate
    ) {
      throw new BadRequestException('Invalid sprint date range');
    }

    return {
      name,
      goal,
      startDate: input.startDate,
      endDate: input.endDate,
    };
  }

  private async databaseTime(tx: Prisma.TransactionClient) {
    const [row] = await tx.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS now
    `;

    return row.now;
  }

  private async lockAssignedTasks(
    tx: Prisma.TransactionClient,
    input: SprintRefInput,
  ) {
    await tx.$queryRaw<{ id: string }[]>`
      SELECT t.id
      FROM "Task" t
      JOIN "SprintTask" st
        ON st."taskId" = t.id
        AND st."organizationId" = t."organizationId"
        AND st."projectId" = t."projectId"
      WHERE st."sprintId" = ${input.sprintId}
        AND st."organizationId" = ${input.organizationId}
        AND st."projectId" = ${input.projectId}
        AND st."releasedAt" IS NULL
      ORDER BY t.id
      FOR UPDATE OF t
    `;
  }

  async create(userId: string, input: SprintDetailsInput) {
    const details = this.validateDetails(input);

    return this.write(userId, input, tx =>
      tx.sprint.create({
        data: {
          ...this.scope(input),
          ...details,
          createdById: userId,
        },
        select: sprintSelect,
      }),
    );
  }

  async update(userId: string, input: SprintUpdateInput) {
    const details = this.validateDetails(input);

    return this.write(userId, input, async tx => {
      const sprint = await this.findSprint(tx, input);

      if (sprint.status !== SprintStatus.PLANNED) {
        throw new ConflictException('Sprint is not planned');
      }

      if (
        !(input.expectedUpdatedAt instanceof Date) ||
        input.expectedUpdatedAt.getTime() !== sprint.updatedAt.getTime()
      ) {
        throw new ConflictException(
          'Concurrent update detected, please retry',
        );
      }

      const now = await this.databaseTime(tx);

      const updatedAt = new Date(Math.max(
        now.getTime(),
        sprint.updatedAt.getTime() + 1,
      ));

      return tx.sprint.update({
        where: {
          id: sprint.id,
          updatedAt: sprint.updatedAt,
        },
        data: { ...details, updatedAt },
        select: sprintSelect,
      });
    });
  }

  async addTask(userId: string, input: SprintTaskInput) {
    return this.write(userId, input, async tx => {
      const sprint = await this.findSprint(tx, input);

      if (sprint.status !== SprintStatus.PLANNED) {
        throw new ConflictException('Sprint is not planned');
      }

      const task = await tx.task.findFirst({
        where: {
          id: input.taskId,
          ...this.scope(input),
          parentId: null,
          deletedAt: null,
          status: { not: TaskStatus.DONE },
        },
        select: { id: true },
      });

      if (!task) {
        throw new NotFoundException('Task not found');
      }

      const existing = await tx.sprintTask.findFirst({
        where: {
          ...this.scope(input),
          taskId: task.id,
          releasedAt: null,
        },
        select: { id: true },
      });

      if (existing) {
        throw new ConflictException('Task already belongs to a sprint');
      }

      const count = await tx.sprintTask.count({
        where: {
          ...this.scope(input),
          sprintId: sprint.id,
          releasedAt: null,
        },
      });

      if (count >= MAX_SPRINT_TASKS) {
        throw new BadRequestException('Sprint task limit exceeded');
      }

      await tx.sprintTask.create({
        data: {
          ...this.scope(input),
          sprintId: sprint.id,
          taskId: task.id,
        },
      });

      return true;
    });
  }

  async removeTask(userId: string, input: SprintTaskInput) {
    return this.write(userId, input, async tx => {
      const sprint = await this.findSprint(tx, input);

      if (sprint.status !== SprintStatus.PLANNED) {
        throw new ConflictException('Sprint is not planned');
      }

      const result = await tx.sprintTask.updateMany({
        where: {
          ...this.scope(input),
          sprintId: sprint.id,
          taskId: input.taskId,
          releasedAt: null,
        },
        data: {
          releasedAt: await this.databaseTime(tx),
        },
      });

      if (result.count !== 1) {
        throw new NotFoundException('Task not found');
      }

      return true;
    });
  }

  async start(userId: string, input: SprintRefInput) {
    return this.write(userId, input, async tx => {
      const sprint = await this.findSprint(tx, input);

      if (sprint.status !== SprintStatus.PLANNED) {
        throw new ConflictException('Sprint is not planned');
      }

      const active = await tx.sprint.findFirst({
        where: {
          ...this.scope(input),
          status: SprintStatus.ACTIVE,
        },
        select: { id: true },
      });

      if (active) {
        throw new ConflictException('Project already has an active sprint');
      }

      await this.lockAssignedTasks(tx, input);

      // Release deleted planned tasks before establishing the baseline.
      await tx.sprintTask.updateMany({
        where: {
          ...this.scope(input),
          sprintId: sprint.id,
          releasedAt: null,
          task: {
            deletedAt: { not: null },
          },
        },
        data: {
          releasedAt: await this.databaseTime(tx),
        },
      });

      const assignments = await tx.sprintTask.findMany({
        where: {
          ...this.scope(input),
          sprintId: sprint.id,
          releasedAt: null,
        },
        select: {
          task: {
            select: {
              deletedAt: true,
              parentId: true,
              status: true,
            },
          },
        },
        take: MAX_SPRINT_TASKS + 1,
      });

      if (assignments.length > MAX_SPRINT_TASKS) {
        throw new BadRequestException('Sprint task limit exceeded');
      }

      if (assignments.some(({ task }) =>
        task.deletedAt !== null ||
        task.parentId !== null ||
        task.status === TaskStatus.DONE
      )) {
        throw new ConflictException(
          'Sprint contains unavailable tasks',
        );
      }

      return tx.sprint.update({
        where: { id: sprint.id },
        data: {
          status: SprintStatus.ACTIVE,
          startedAt: await this.databaseTime(tx),
          baselineTaskCount: assignments.length,
        },
        select: sprintSelect,
      });
    });
  }

  async complete(userId: string, input: SprintRefInput) {
    return this.write(userId, input, async tx => {
      const sprint = await this.findSprint(tx, input);

      if (sprint.status !== SprintStatus.ACTIVE) {
        throw new ConflictException('Sprint is not active');
      }

      await this.lockAssignedTasks(tx, input);

      const clock = await this.databaseTime(tx);

      const previous = await tx.sprintTask.aggregate({
        where: {
          ...this.scope(input),
          sprintId: sprint.id,
          releasedAt: { not: null },
        },
        _max: { releasedAt: true },
      });

      // Distinguish completion from earlier assignment releases.
      const now = new Date(Math.max(
        clock.getTime(),
        (previous._max.releasedAt?.getTime() ?? 0) + 1,
        sprint.startedAt!.getTime(),
      ));

      // Freeze historical status/title and release every assignment.
      // Deleted tasks are released but excluded from completed metrics.
      await tx.$executeRaw`
        UPDATE "SprintTask" AS st
        SET
          "releasedAt" = ${now},
          "statusAtClose" = CASE
            WHEN t."deletedAt" IS NULL THEN t.status
            ELSE NULL
          END,
          "titleAtClose" = CASE
            WHEN t."deletedAt" IS NULL THEN t.title
            ELSE NULL
          END
        FROM "Task" AS t
        WHERE st."taskId" = t.id
          AND st."organizationId" = t."organizationId"
          AND st."projectId" = t."projectId"
          AND st."sprintId" = ${sprint.id}
          AND st."organizationId" = ${input.organizationId}
          AND st."projectId" = ${input.projectId}
          AND st."releasedAt" IS NULL
      `;

      return tx.sprint.update({
        where: { id: sprint.id },
        data: {
          status: SprintStatus.COMPLETED,
          completedAt: now,
        },
        select: sprintSelect,
      });
    });
  }


  private async analytics(
    tx: Prisma.TransactionClient,
    input: SprintScopeInput,
    selected: Prisma.SprintGetPayload<{
      select: typeof sprintSelect;
    }> | null,
  ) {
    const scope = this.scope(input);

    const history = await tx.sprint.findMany({
      where: {
        ...scope,
        status: SprintStatus.COMPLETED,
      },
      select: {
        id: true,
        name: true,
        completedAt: true,
        baselineTaskCount: true,
        _count: {
          select: {
            assignments: {
              where: {
                statusAtClose: TaskStatus.DONE,
              },
            },
          },
        },
      },
      orderBy: [
        { completedAt: 'desc' },
        { id: 'desc' },
      ],
      take: 10,
    });

    const velocity = history.reverse().map(sprint => ({
      sprintId: sprint.id,
      name: sprint.name,
      completedAt: sprint.completedAt!,
      plannedTasks: sprint.baselineTaskCount ?? 0,
      completedTasks: sprint._count.assignments,
    }));

    if (!selected?.startedAt) {
      return {
        velocity,
        burndown: [],
        burndownHistoryAvailable: false,
      };
    }

    const completed =
      selected.status === SprintStatus.COMPLETED;

    const [clock] = await tx.$queryRaw<{ now: Date }[]>`
      SELECT transaction_timestamp() AS now
    `;

    const observedAt = selected.completedAt ?? clock.now;

    const assignments = await tx.sprintTask.findMany({
      where: {
        ...scope,
        sprintId: selected.id,
        releasedAt: completed
          ? selected.completedAt
          : null,
      },
      select: {
        taskId: true,
        statusAtClose: true,
        task: {
          select: {
            status: true,
            deletedAt: true,
          },
        },
      },
      take: MAX_SPRINT_TASKS + 1,
    });

    if (assignments.length > MAX_SPRINT_TASKS) {
      throw new BadRequestException('Sprint task limit exceeded');
    }

    const events = await tx.taskActivity.findMany({
      where: {
        organizationId: input.organizationId,
        taskId: {
          in: assignments.map(row => row.taskId),
        },
        type: {
          in: [
            'TASK_STATUS_CHANGED',
            'TASK_APPROVED',
            'TASK_CHANGES_REQUESTED',
            'TASK_DELETED',
          ],
        },
        createdAt: {
          gte: selected.startedAt,
          lte: observedAt,
        },
      },
      select: {
        taskId: true,
        type: true,
        details: true,
        createdAt: true,
      },
      orderBy: [
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      take: 10001,
    });

    const result = calculateBurndown({
      startedAt: selected.startedAt,
      endDate: selected.endDate,
      observedAt,
      baseline: selected.baselineTaskCount ?? 0,
      tasks: assignments.map(row => {
        const status = completed
          ? row.statusAtClose
          : row.task.deletedAt
            ? null
            : row.task.status;

        return {
          taskId: row.taskId,
          state: status === null
            ? 'REMOVED'
            : status === TaskStatus.DONE
              ? 'DONE'
              : 'OPEN',
        };
      }),
      events: events.slice(0, 10000),
      truncated: events.length > 10000,
    });

    return {
      velocity,
      burndown: result.points,
      burndownHistoryAvailable: result.historyAvailable,
    };
  }

  async workspace(
    userId: string,
    input: SprintWorkspaceInput,
  ): Promise<SprintWorkspace> {
    const page = input.page ?? 0;

    if (!Number.isInteger(page) || page < 0 || page > 1000) {
      throw new BadRequestException('Invalid sprint page');
    }

    return this.prisma.$transaction(async tx => {
      const { canManage } = await this.access(tx, userId, input);
      const scope = this.scope(input);

      const [sprints, active, backlogRows] = await Promise.all([
        tx.sprint.findMany({
          where: scope,
          select: sprintSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: page * PAGE_SIZE,
          take: PAGE_SIZE + 1,
        }),

        tx.sprint.findFirst({
          where: { ...scope, status: SprintStatus.ACTIVE },
          select: sprintSelect,
        }),

        tx.task.findMany({
          where: {
            ...scope,
            parentId: null,
            deletedAt: null,
            status: { not: TaskStatus.DONE },
            sprintAssignments: {
              none: { releasedAt: null },
            },
          },
          select: {
            id: true,
            title: true,
            status: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: MAX_BACKLOG_TASKS + 1,
        }),
      ]);

      if (backlogRows.length > MAX_BACKLOG_TASKS) {
        throw new BadRequestException('Sprint backlog limit exceeded');
      }

      const selectedSprint = input.sprintId
        ? await this.findSprint(tx, {
          ...scope,
          sprintId: input.sprintId,
        })
        : active ?? sprints[0] ?? null;

      let board: SprintBoardTask[] = [];

      if (selectedSprint) {
        const completed =
          selectedSprint.status === SprintStatus.COMPLETED;

        const assignments = await tx.sprintTask.findMany({
          where: {
            ...scope,
            sprintId: selectedSprint.id,
            ...(completed ? {
              statusAtClose: { not: null },
              titleAtClose: { not: null },
            } : {
              releasedAt: null,
              task: { deletedAt: null },
            }),
          },
          select: {
            taskId: true,
            statusAtClose: true,
            titleAtClose: true,
            task: {
              select: { title: true, status: true },
            },
          },
          orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
          take: MAX_SPRINT_TASKS + 1,
        });

        if (assignments.length > MAX_SPRINT_TASKS) {
          throw new BadRequestException('Sprint task limit exceeded');
        }

        board = assignments.map(row => ({
          taskId: row.taskId,
          title: completed ? row.titleAtClose! : row.task.title,
          status: completed ? row.statusAtClose! : row.task.status,
        }));
      }

      const completedTasks = board.filter(
        task => task.status === TaskStatus.DONE,
      ).length;

      const backlog = backlogRows.map(task => ({
        taskId: task.id,
        title: task.title,
        status: task.status,
      }));

      const analytics = await this.analytics(
        tx, input, selectedSprint,
      );

      return {
        ...analytics,
        projectId: input.projectId,
        canManage,
        activeSprintId: active?.id ?? null,
        sprints: sprints.slice(0, PAGE_SIZE),
        hasMore: sprints.length > PAGE_SIZE,
        selectedSprint,
        board,
        backlog,
        completedTasks,
        totalTasks: board.length,
        progress: board.length
          ? Math.round(completedTasks * 100 / board.length)
          : 0,
      };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }
}
