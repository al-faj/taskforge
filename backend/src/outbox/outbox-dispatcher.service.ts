import { GITHUB_WEBHOOK_EVENT } from '../github-integration/github-webhook-keyring.js';
import {
  GitHubWebhookQueueService,
  isGitHubWebhookQueuePayload,
  type GitHubWebhookQueuePayload,
} from '../github-integration/github-webhook-queue.service.js';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { AiPlanningJobStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  QueuesService,
  TaskEventPayload,
} from '../queues/queues.service.js';
import { runtimeTuning } from '../config/runtime-tuning.js';
import {
  AI_JOB_REQUESTED_EVENT,
} from '../ai-planning/ai-planning.constants.js';
import {
  AiPlanningQueueService,
  type AiPlanningQueuePayload,
} from '../ai-planning/ai-planning-queue.service.js';
import { AiPlanningRecoveryService } from '../ai-planning/ai-planning-recovery.service.js';

interface ClaimedOutboxEvent {
  id: string;
  eventType: string;
  payload: Prisma.JsonValue;
  attempts: number;
}

type ParsedEvent =
  | { kind: 'task'; payload: TaskEventPayload }
  | { kind: 'ai'; payload: AiPlanningQueuePayload }
  | { kind: 'github'; payload: GitHubWebhookQueuePayload };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ACTIVE_POLL_INTERVAL_MS = 250;
const BATCH_SIZE = 25;
const MAX_ATTEMPTS = 10;
const LOCK_TIMEOUT_MS = 60_000;
const BASE_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;

@Injectable()
export class OutboxDispatcherService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxDispatcherService.name);
  private readonly workerId = randomUUID();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queuesService: QueuesService,
    @Optional() private readonly aiQueue?: AiPlanningQueueService,
    @Optional() private readonly aiRecovery?: AiPlanningRecoveryService,
    @Optional() private readonly githubQueue?: GitHubWebhookQueueService,
  ) {}

  onModuleInit(): void {
    this.schedulePoll(0);
    this.logger.log({ event: 'outbox.dispatcher.started', message: 'Outbox dispatcher started' });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    const deadline = Date.now() + 5_000;

    while (this.running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    if (this.running) {
      this.logger.warn({
        event: 'outbox.dispatcher.shutdown_timed_out',
        message: 'Outbox shutdown deadline exceeded; stale-lock recovery will retry unfinished events',
      });

      throw new Error('Outbox dispatcher shutdown deadline exceeded');
    }

    this.logger.log({ event: 'outbox.dispatcher.stopped', message: 'Outbox dispatcher stopped' });
  }

  async dispatchBatch(): Promise<number> {
    if (this.running || this.stopped) {
      return 0;
    }

    this.running = true;
    let events: ClaimedOutboxEvent[] = [];
    let processedCount = 0;

    try {
      events = await this.claimBatch();

      for (const event of events) {
        if (this.stopped) {
          break;
        }

        await this.publishEvent(event);
        processedCount += 1;
      }
    } catch (error) {
      this.logger.error({ event: 'outbox.batch.failed', message: 'Outbox batch failed', error });
    } finally {
      const unprocessedEvents = events.slice(processedCount);

      if (unprocessedEvents.length > 0) {
        try {
          await this.prisma.outboxEvent.updateMany({
            where: {
              id: { in: unprocessedEvents.map((event) => event.id) },
              lockedBy: this.workerId,
              publishedAt: null,
            },
            data: {
              lockedAt: null,
              lockedBy: null,
            },
          });
        } catch (error) {
          this.logger.error({
            event: 'outbox.lock_release.failed',
            message: 'Could not release locks for unprocessed outbox events; stale-lock recovery will retry',
            error,
          });
        }
      }

      this.running = false;
    }

    return processedCount;
  }

  private schedulePoll(delayMs: number): void {
    if (this.stopped) return;

    this.timer = setTimeout(() => {
      void this.poll();
    }, delayMs);
    this.timer.unref();
  }

  private async poll(): Promise<void> {
    const processedCount = await this.dispatchBatch();
    this.schedulePoll(
      processedCount > 0
        ? ACTIVE_POLL_INTERVAL_MS
        : runtimeTuning.outboxPollIntervalMs,
    );
  }

  private async claimBatch(): Promise<ClaimedOutboxEvent[]> {
    return this.prisma.$transaction(async (tx) => {
      const events = await tx.$queryRaw<ClaimedOutboxEvent[]>(
        Prisma.sql`
          SELECT "id", "eventType", "payload", "attempts"
          FROM "OutboxEvent"
          WHERE "publishedAt" IS NULL
            AND (
              ${this.aiQueue !== undefined}
              OR "eventType" <> ${AI_JOB_REQUESTED_EVENT}
            )
            AND (
              ${this.githubQueue !== undefined}
              OR "eventType" <> ${GITHUB_WEBHOOK_EVENT}
            )
            AND "attempts" < ${MAX_ATTEMPTS}
            AND "nextAttemptAt" <= NOW()
            AND (
              "lockedAt" IS NULL
              OR "lockedAt" < NOW() - (${LOCK_TIMEOUT_MS} * INTERVAL '1 millisecond')
            )
          ORDER BY "createdAt" ASC
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        `,
      );

      if (events.length === 0) {
        return [];
      }

      await tx.outboxEvent.updateMany({
        where: {
          id: { in: events.map((event) => event.id) },
        },
        data: {
          lockedAt: new Date(),
          lockedBy: this.workerId,
        },
      });

      return events;
    });
  }

  private async publishEvent(event: ClaimedOutboxEvent): Promise<void> {
    try {
      const parsed = this.parsePayload(event);

      if (parsed.kind === 'task') {
        await this.queuesService.enqueueTaskEvent(parsed.payload);
      } else if (parsed.kind === 'github') {
        if (!this.githubQueue) {
          throw new Error('GitHub webhook queue is disabled');
        }

        await this.githubQueue.enqueue(parsed.payload);
      } else {
        if (!this.aiQueue) {
          throw new Error('AI planner queue is disabled');
        }
        await this.aiQueue.enqueue(parsed.payload);
        await this.prisma.aiPlanningJob.updateMany({
          where: {
            id: parsed.payload.jobId,
            organizationId: parsed.payload.organizationId,
            status: AiPlanningJobStatus.PENDING,
          },
          data: { status: AiPlanningJobStatus.QUEUED },
        });
      }

      await this.prisma.outboxEvent.updateMany({
        where: {
          id: event.id,
          lockedBy: this.workerId,
          publishedAt: null,
        },
        data: {
          publishedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
    } catch (error) {
      await this.recordFailure(event, error);
    }
  }

  private parsePayload(event: ClaimedOutboxEvent): ParsedEvent {
    const payload = event.payload;

    if (event.eventType === GITHUB_WEBHOOK_EVENT) {
      if (!isGitHubWebhookQueuePayload(payload)) {
        throw new Error('Invalid GitHub webhook outbox payload');
      }

      return {
        kind: 'github',
        payload: {
          deliveryId: payload.deliveryId,
          organizationId: payload.organizationId,
        },
      };
    }

    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw new Error(`Outbox event ${event.id} has an invalid payload.`);
    }

    const data = payload as Record<string, unknown>;
    if (event.eventType === AI_JOB_REQUESTED_EVENT) {
      if (
        Object.keys(data).sort().join(',') !== 'jobId,organizationId' ||
        typeof data.jobId !== 'string' ||
        !UUID_PATTERN.test(data.jobId) ||
        typeof data.organizationId !== 'string' ||
        !UUID_PATTERN.test(data.organizationId)
      ) {
        throw new Error(`Outbox event ${event.id} has an invalid AI event payload.`);
      }
      return {
        kind: 'ai',
        payload: {
          jobId: data.jobId,
          organizationId: data.organizationId,
        },
      };
    }

    const validTypes = [
      'TASK_CREATED',
      'TASK_ASSIGNED',
      'TASK_STATUS_CHANGED',
    ];

    if (
      typeof data.eventId !== 'string' ||
      data.eventId.trim() === '' ||
      typeof data.organizationId !== 'string' ||
      typeof data.taskId !== 'string' ||
      typeof data.actorId !== 'string' ||
      typeof data.eventType !== 'string' ||
      !validTypes.includes(data.eventType) ||
      data.eventType !== event.eventType ||
      typeof data.occurredAt !== 'string' ||
      Number.isNaN(Date.parse(data.occurredAt))
    ) {
      throw new Error(`Outbox event ${event.id} has an invalid event payload.`);
    }

    return { kind: 'task', payload: data as unknown as TaskEventPayload };
  }

  private async recordFailure(
    event: ClaimedOutboxEvent,
    error: unknown,
  ): Promise<void> {
    const nextAttempts = event.attempts + 1;
    const message = event.eventType === GITHUB_WEBHOOK_EVENT
      ? 'GitHub webhook queue publication failed'
      : event.eventType === AI_JOB_REQUESTED_EVENT
        ? 'AI queue publication failed'
        : error instanceof Error
        ? error.message
        : String(error);

    const delayMs = Math.min(
      BASE_RETRY_DELAY_MS * 2 ** Math.max(0, nextAttempts - 1),
      MAX_RETRY_DELAY_MS,
    );

    try {
      await this.prisma.outboxEvent.updateMany({
        where: {
          id: event.id,
          lockedBy: this.workerId,
          publishedAt: null,
        },
        data: {
          attempts: { increment: 1 },
          nextAttemptAt: new Date(Date.now() + delayMs),
          lockedAt: null,
          lockedBy: null,
          lastError:
            nextAttempts >= MAX_ATTEMPTS
              ? `[EXHAUSTED ${MAX_ATTEMPTS}/${MAX_ATTEMPTS}] ${message}`.slice(0, 2_000)
              : message.slice(0, 2_000),
        },
      });

      if (nextAttempts >= MAX_ATTEMPTS) {
        this.logger.error({
          event: 'outbox.event.exhausted',
          message: 'Outbox event exhausted publication attempts',
          attempts: MAX_ATTEMPTS,
        });
        if (event.eventType === AI_JOB_REQUESTED_EVENT && this.aiRecovery) {
          const parsed = this.parsePayload(event);
          if (parsed.kind === 'ai') {
            await this.aiRecovery.publicationExhausted(
              parsed.payload.jobId,
              parsed.payload.organizationId,
            );
          }
        }
      } else {
        this.logger.warn({
          event: 'outbox.event.retry_scheduled',
          message: 'Outbox event publication failed; retry scheduled',
          attempt: nextAttempts,
          maximum_attempts: MAX_ATTEMPTS,
          retry_delay_ms: delayMs,
        });
      }
    } catch (recordError) {
      this.logger.error({
        event: 'outbox.failure_record.failed',
        message: 'Could not record outbox failure; stale-lock recovery will retry',
        error: recordError,
      });
    }
  }
}
