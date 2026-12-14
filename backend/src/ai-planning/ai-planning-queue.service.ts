import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { startupFailureDiagnostic } from '../common/startup-failure.js';
import { AI_PLANNER_QUEUE } from './ai-planning.constants.js';

export type AiPlanningQueuePayload = {
  jobId: string;
  organizationId: string;
};

@Injectable()
export class AiPlanningQueueService {
  private readonly logger = new Logger(AiPlanningQueueService.name);

  constructor(
    @InjectQueue(AI_PLANNER_QUEUE)
    private readonly queue: Queue<AiPlanningQueuePayload>,
  ) {
    this.queue.on?.('error', (error: Error) => {
      this.logger.warn({
        event: 'redis.ai_planner_queue.connection_error',
        message: 'AI planner queue connection error',
        ...startupFailureDiagnostic(error),
      });
    });
  }

  private queueId(jobId: string): string {
    return `ai-planner-${jobId}`;
  }

  async enqueue(input: AiPlanningQueuePayload): Promise<Job<AiPlanningQueuePayload>> {
    const queueId = this.queueId(input.jobId);
    const existing = await this.queue.getJob(queueId);
    if (existing) {
      const state = await existing.getState();
      if (!['completed', 'failed'].includes(state)) return existing;
      await existing.remove();
    }
    return this.queue.add('plan', input, {
      jobId: queueId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2_000 },
      removeOnComplete: 500,
      removeOnFail: 1_000,
    });
  }

  async hasRunnableJob(jobId: string): Promise<boolean> {
    const job = await this.queue.getJob(this.queueId(jobId));
    if (!job) return false;
    return !['completed', 'failed'].includes(await job.getState());
  }
}
