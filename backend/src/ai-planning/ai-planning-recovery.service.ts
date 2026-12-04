import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  AiPlanningJobStatus,
  AiQuotaReservationStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AiPlanningProcessorService } from './ai-planning-processor.service.js';
import { AiPlanningQueueService } from './ai-planning-queue.service.js';

const RECOVERY_INTERVAL_MS = 30_000;
const ORPHAN_AGE_MS = 60_000;
const RECOVERY_BATCH_SIZE = 25;

@Injectable()
export class AiPlanningRecoveryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AiPlanningRecoveryService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: AiPlanningQueueService,
    private readonly processor: AiPlanningProcessorService,
  ) {}

  onModuleInit(): void {
    this.schedule(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const deadline = Date.now() + 5_000;
    while (this.running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.scan(), delay);
    this.timer.unref();
  }

  async publicationExhausted(
    jobId: string,
    organizationId: string,
  ): Promise<void> {
    await this.processor.failPublication(jobId, organizationId);
  }

  private async recoverOne(operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch {
      this.logger.warn({
        event: 'ai_planner.recovery.job_failed',
        message: 'AI planner job recovery failed',
      });
    }
  }

  async scan(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      const now = new Date();
      const expired = await this.prisma.aiPlanningJob.findMany({
        where: {
          status: AiPlanningJobStatus.RUNNING,
          leaseExpiresAt: { lte: now },
        },
        orderBy: { leaseExpiresAt: 'asc' },
        take: RECOVERY_BATCH_SIZE,
        select: { id: true, organizationId: true },
      });
      for (const job of expired) {
        await this.recoverOne(() =>
          this.processor.recoverExpired(job.id, job.organizationId),
        );
      }

      const terminalReservations = await this.prisma.aiPlanningJob.findMany({
        where: {
          reservationStatus: AiQuotaReservationStatus.RESERVED,
          status: {
            in: [
              AiPlanningJobStatus.SUCCEEDED,
              AiPlanningJobStatus.FAILED,
              AiPlanningJobStatus.CANCELLED,
              AiPlanningJobStatus.STALE,
            ],
          },
        },
        orderBy: { updatedAt: 'asc' },
        take: RECOVERY_BATCH_SIZE,
        select: { id: true, organizationId: true },
      });
      for (const job of terminalReservations) {
        await this.recoverOne(() =>
          this.processor.repairTerminalReservation(
            job.id,
            job.organizationId,
          ),
        );
      }

      const orphaned = await this.prisma.aiPlanningJob.findMany({
        where: {
          status: {
            in: [AiPlanningJobStatus.PENDING, AiPlanningJobStatus.QUEUED],
          },
          updatedAt: { lte: new Date(Date.now() - ORPHAN_AGE_MS) },
        },
        orderBy: { updatedAt: 'asc' },
        take: RECOVERY_BATCH_SIZE,
        select: { id: true, organizationId: true },
      });
      for (const job of orphaned) {
        await this.recoverOne(async () => {
          if (!(await this.queue.hasRunnableJob(job.id))) {
            await this.queue.enqueue({
              jobId: job.id,
              organizationId: job.organizationId,
            });
            await this.prisma.aiPlanningJob.updateMany({
              where: {
                id: job.id,
                status: {
                  in: [AiPlanningJobStatus.PENDING, AiPlanningJobStatus.QUEUED],
                },
              },
              data: { status: AiPlanningJobStatus.QUEUED },
            });
          }
        });
      }
    } catch {
      this.logger.error({
        event: 'ai_planner.recovery.failed',
        message: 'AI planner recovery scan failed',
      });
    } finally {
      this.running = false;
      this.schedule(RECOVERY_INTERVAL_MS);
    }
  }
}
