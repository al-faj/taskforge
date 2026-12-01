import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiPlanningDraftStatus,
  AiPlanningJobStatus,
  AiPlanningVersionSource,
  Prisma,
  ProjectStatus,
  Role,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { TaskDependenciesService } from '../tasks/task-dependencies.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import type { CreateTaskInput } from '../tasks/dto/create-task.input.js';
import { containsUnsupportedControlCharacters } from '../common/validation/input-validation.js';
import {
  emptyPlannerDocument,
  PLANNER_LIMITS,
  type PlannerDocument,
  validatePlannerDocument,
  validateRequirements,
} from './planner-document.js';
import type {
  ApproveAiPlanningDraftInput,
  CreateAiPlanningDraftInput,
  ListAiPlanningDraftsInput,
  UpdateAiPlanningDraftInput,
} from './dto/ai-planning.input.js';

type DraftRecord = {
  id: string;
  organizationId: string;
  projectId: string;
  createdById: string;
  status: AiPlanningDraftStatus;
  requirements: string;
  currentVersion: number;
  approvalIdempotencyKey: string | null;
  approvedTaskIds: Prisma.JsonValue | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  versions: { document: Prisma.JsonValue }[];
};

type PlannerClient = PrismaService | Prisma.TransactionClient;

const ACTIVE_JOB_STATUSES = [
  AiPlanningJobStatus.PENDING,
  AiPlanningJobStatus.QUEUED,
  AiPlanningJobStatus.RUNNING,
] as const;

@Injectable()
export class AiPlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly tasks: TasksService,
    private readonly dependencies: TaskDependenciesService,
  ) {}

  private assertEnabled(): void {
    if ((this.config.get<string>('AI_PLANNER_PROVIDER') ?? 'disabled') === 'disabled') {
      throw new NotFoundException('AI Project Planner is disabled');
    }
  }

  private async assertAccess(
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

  private async assertLockedAccess(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    projectId: string,
  ): Promise<void> {
    // Keep this lock order stable: project, organization member, project member,
    // then draft. The project lock also matches dependency writes, preventing
    // lock-upgrade deadlocks between approvals for different drafts.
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

  private async runSerializable<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
    uniqueConflictMessage?: string,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(operation, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          const isRetryableConflict =
            error.code === 'P2034' ||
            (error.code === 'P2010' &&
              (error.meta?.code === '40001' ||
                error.meta?.code === '40P01'));

          if (isRetryableConflict) {
            if (attempt < 2) continue;
            throw new ConflictException(
              'Concurrent planning update detected; refresh and try again',
            );
          }
          if (error.code === 'P2002' && uniqueConflictMessage) {
            throw new ConflictException('Approval idempotency key is already in use');
          }
        }
        throw error;
      }
    }
    throw new ConflictException(
      'Concurrent planning update detected; refresh and try again',
    );
  }

  private view(draft: DraftRecord) {
    const current = draft.versions[0];
    if (!current) throw new Error('Planning draft has no current version');
    return {
      id: draft.id,
      organizationId: draft.organizationId,
      projectId: draft.projectId,
      createdById: draft.createdById,
      status: draft.status,
      requirements: draft.requirements,
      currentVersion: draft.currentVersion,
      document: JSON.stringify(current.document),
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      approvedAt: draft.approvedAt,
    };
  }

  private currentVersionInclude() {
    return {
      versions: {
        where: { version: { gte: 1 } },
        orderBy: { version: 'desc' as const },
        take: 1,
        select: { document: true },
      },
    };
  }

  async create(userId: string, input: CreateAiPlanningDraftInput) {
    this.assertEnabled();
    const requirements = validateRequirements(input.requirements);
    const document = input.document
      ? validatePlannerDocument(input.document)
      : emptyPlannerDocument();
    const draft = await this.runSerializable(async (tx) => {
      await this.assertLockedAccess(
        tx,
        userId,
        input.organizationId,
        input.projectId,
      );
      const created = await tx.aiPlanningDraft.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          createdById: userId,
          requirements,
        },
      });
      await tx.aiPlanningDraftVersion.create({
        data: {
          draftId: created.id,
          organizationId: input.organizationId,
          version: 1,
          source: AiPlanningVersionSource.CREATED,
          document: document as unknown as Prisma.InputJsonValue,
          createdById: userId,
        },
      });
      return tx.aiPlanningDraft.findUniqueOrThrow({
        where: { id_organizationId: { id: created.id, organizationId: input.organizationId } },
        include: this.currentVersionInclude(),
      });
    });
    return this.view(draft as DraftRecord);
  }

  async get(userId: string, organizationId: string, draftId: string) {
    this.assertEnabled();
    const draft = await this.prisma.aiPlanningDraft.findFirst({
      where: { id: draftId, organizationId },
      include: this.currentVersionInclude(),
    });
    if (!draft) throw new NotFoundException('Planning draft not found');
    await this.assertAccess(this.prisma, userId, organizationId, draft.projectId);
    return this.view(draft as DraftRecord);
  }

  async list(userId: string, input: ListAiPlanningDraftsInput) {
    this.assertEnabled();
    const first = input.first ?? 20;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new BadRequestException('Invalid planning draft page size');
    }
    await this.assertAccess(
      this.prisma,
      userId,
      input.organizationId,
      input.projectId,
    );
    const drafts = await this.prisma.aiPlanningDraft.findMany({
      where: {
        organizationId: input.organizationId,
        projectId: input.projectId,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: first,
      include: this.currentVersionInclude(),
    });
    return drafts.map((draft) => this.view(draft as DraftRecord));
  }

  async update(userId: string, input: UpdateAiPlanningDraftInput) {
    this.assertEnabled();
    const document = validatePlannerDocument(input.document);
    const updated = await this.runSerializable(async (tx) => {
      const draft = await tx.aiPlanningDraft.findFirst({
        where: { id: input.draftId, organizationId: input.organizationId },
      });
      if (!draft) throw new NotFoundException('Planning draft not found');
      await this.assertLockedAccess(
        tx,
        userId,
        input.organizationId,
        draft.projectId,
      );
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "AiPlanningDraft"
        WHERE "id" = ${input.draftId} AND "organizationId" = ${input.organizationId}
        FOR UPDATE
      `;
      if (locked.length !== 1) throw new NotFoundException('Planning draft not found');
      if (draft.status !== AiPlanningDraftStatus.DRAFT) {
        throw new ConflictException('Approved planning drafts cannot be changed');
      }

      const changed = await tx.aiPlanningDraft.updateMany({
        where: {
          id: input.draftId,
          organizationId: input.organizationId,
          status: AiPlanningDraftStatus.DRAFT,
          currentVersion: input.expectedVersion,
        },
        data: { currentVersion: { increment: 1 } },
      });
      if (changed.count !== 1) {
        throw new ConflictException('Planning draft version changed; refresh and try again');
      }

      const nextVersion = input.expectedVersion + 1;
      await tx.aiPlanningDraftVersion.create({
        data: {
          draftId: input.draftId,
          organizationId: input.organizationId,
          version: nextVersion,
          source: AiPlanningVersionSource.MANUAL,
          document: document as unknown as Prisma.InputJsonValue,
          createdById: userId,
        },
      });
      const versions = await tx.aiPlanningDraftVersion.findMany({
        where: { draftId: input.draftId, organizationId: input.organizationId },
        orderBy: { version: 'desc' },
        select: { id: true, version: true },
      });
      const activeJobs = await tx.aiPlanningJob.findMany({
        where: {
          draftId: input.draftId,
          organizationId: input.organizationId,
          status: { in: [...ACTIVE_JOB_STATUSES] },
        },
        select: { baseVersion: true, resultVersion: true },
      });
      const protectedVersions = new Set(
        activeJobs.flatMap(({ baseVersion, resultVersion }) =>
          resultVersion === null ? [baseVersion] : [baseVersion, resultVersion],
        ),
      );
      const expired = versions
        .slice(PLANNER_LIMITS.retainedVersions)
        .filter(({ version }) => !protectedVersions.has(version));
      if (expired.length > 0) {
        await tx.aiPlanningDraftVersion.deleteMany({
          where: {
            id: { in: expired.map(({ id }) => id) },
            draftId: input.draftId,
            organizationId: input.organizationId,
          },
        });
      }
      return tx.aiPlanningDraft.findUniqueOrThrow({
        where: { id_organizationId: { id: input.draftId, organizationId: input.organizationId } },
        include: this.currentVersionInclude(),
      });
    });
    return this.view(updated as DraftRecord);
  }

  private taskInput(
    organizationId: string,
    projectId: string,
    task: PlannerDocument['tasks'][number] | PlannerDocument['tasks'][number]['subtasks'][number],
  ): CreateTaskInput {
    return {
      organizationId,
      projectId,
      title: task.title,
      ...(task.description === null ? {} : { description: task.description }),
      priority: task.priority,
      ...(task.dueDate === null ? {} : { dueDate: new Date(task.dueDate) }),
    };
  }

  private approvedIds(value: Prisma.JsonValue | null): string[] {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      throw new Error('Approved planning draft has invalid task references');
    }
    return value as string[];
  }

  async approve(userId: string, input: ApproveAiPlanningDraftInput) {
    this.assertEnabled();
    const idempotencyKey = input.idempotencyKey.trim();
    if (
      idempotencyKey === '' ||
      idempotencyKey.length > 128 ||
      containsUnsupportedControlCharacters(idempotencyKey)
    ) {
      throw new BadRequestException('Invalid approval idempotency key');
    }
    return this.runSerializable(async (tx) => {
      const candidate = await tx.aiPlanningDraft.findFirst({
        where: { id: input.draftId, organizationId: input.organizationId },
        select: { projectId: true },
      });
      if (!candidate) throw new NotFoundException('Planning draft not found');
      await this.assertLockedAccess(
        tx,
        userId,
        input.organizationId,
        candidate.projectId,
      );
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "AiPlanningDraft"
        WHERE "id" = ${input.draftId} AND "organizationId" = ${input.organizationId}
        FOR UPDATE
      `;
      if (locked.length !== 1) throw new NotFoundException('Planning draft not found');
      const draft = await tx.aiPlanningDraft.findFirst({
        where: { id: input.draftId, organizationId: input.organizationId },
        include: this.currentVersionInclude(),
      });
      if (!draft) throw new NotFoundException('Planning draft not found');

      if (draft.status === AiPlanningDraftStatus.APPROVED) {
        if (draft.approvalIdempotencyKey !== idempotencyKey) {
          throw new ConflictException('Planning draft was already approved');
        }
        return {
          draftId: draft.id,
          taskIds: this.approvedIds(draft.approvedTaskIds),
          alreadyApproved: true,
        };
      }
      if (draft.currentVersion !== input.expectedVersion) {
        throw new ConflictException('Planning draft version changed; refresh and try again');
      }

      const activeJob = await tx.aiPlanningJob.findFirst({
        where: {
          draftId: draft.id,
          organizationId: input.organizationId,
          status: { in: [...ACTIVE_JOB_STATUSES] },
        },
        select: { id: true },
      });
      if (activeJob) {
        throw new ConflictException('Planning draft has an active AI job');
      }

      const document = validatePlannerDocument(draft.versions[0]?.document);
      if (document.tasks.length === 0) {
        throw new BadRequestException('Planning draft must contain at least one task');
      }
      const reserved = await tx.aiPlanningDraft.updateMany({
        where: {
          id: draft.id,
          organizationId: input.organizationId,
          status: AiPlanningDraftStatus.DRAFT,
          currentVersion: input.expectedVersion,
          approvalIdempotencyKey: null,
        },
        data: { approvalIdempotencyKey: idempotencyKey },
      });
      if (reserved.count !== 1) {
        throw new ConflictException('Planning draft was already approved');
      }

      const taskIds: string[] = [];
      const taskByReference = new Map<string, string>();
      for (const root of document.tasks) {
        const task = await this.tasks.createAuthorizedInTransaction(
          tx,
          userId,
          this.taskInput(input.organizationId, draft.projectId, root),
        );
        taskIds.push(task.id);
        taskByReference.set(root.ref, task.id);
        await this.tasks.createChecklistItemsInTransaction(
          tx,
          userId,
          input.organizationId,
          task.id,
          root.checklist.map(({ content }) => content),
        );
        for (const suggestedSubtask of root.subtasks) {
          const subtask = await this.tasks.createAuthorizedInTransaction(
            tx,
            userId,
            this.taskInput(input.organizationId, draft.projectId, suggestedSubtask),
            task.id,
          );
          taskIds.push(subtask.id);
          taskByReference.set(suggestedSubtask.ref, subtask.id);
          await this.tasks.createChecklistItemsInTransaction(
            tx,
            userId,
            input.organizationId,
            subtask.id,
            suggestedSubtask.checklist.map(({ content }) => content),
          );
        }
      }

      for (const edge of document.dependencies) {
        await this.dependencies.addAuthorizedInTransaction(
          tx,
          input.organizationId,
          draft.projectId,
          taskByReference.get(edge.taskRef)!,
          taskByReference.get(edge.blockingTaskRef)!,
        );
      }

      const approved = await tx.aiPlanningDraft.updateMany({
        where: {
          id: draft.id,
          organizationId: input.organizationId,
          status: AiPlanningDraftStatus.DRAFT,
          currentVersion: input.expectedVersion,
          approvalIdempotencyKey: idempotencyKey,
        },
        data: {
          status: AiPlanningDraftStatus.APPROVED,
          approvedTaskIds: taskIds,
          approvedById: userId,
          approvedAt: new Date(),
        },
      });
      if (approved.count !== 1) {
        throw new ConflictException('Planning draft was already approved');
      }
      return { draftId: draft.id, taskIds, alreadyApproved: false };
    }, 'Approval idempotency key is already in use');
  }
}
