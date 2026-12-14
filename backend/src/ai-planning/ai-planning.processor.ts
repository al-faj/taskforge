import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { AI_PLANNER_QUEUE } from './ai-planning.constants.js';
import { AiPlanningProcessorService } from './ai-planning-processor.service.js';
import type { AiPlanningQueuePayload } from './ai-planning-queue.service.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Processor(AI_PLANNER_QUEUE, { concurrency: 1 })
@Injectable()
export class AiPlanningProcessor extends WorkerHost {
  constructor(private readonly processor: AiPlanningProcessorService) {
    super();
  }

  async process(job: Job<AiPlanningQueuePayload>): Promise<void> {
    if (
      job.name !== 'plan' ||
      !job.data ||
      Object.keys(job.data).sort().join(',') !== 'jobId,organizationId' ||
      !UUID_PATTERN.test(job.data.jobId) ||
      !UUID_PATTERN.test(job.data.organizationId)
    ) {
      throw new UnrecoverableError('Invalid AI planner queue payload');
    }
    await this.processor.process(job.data);
  }
}
