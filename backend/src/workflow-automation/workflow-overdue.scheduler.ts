import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';

import {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  findOverdueWorkflowCandidates,
  executeOverdueWorkflow,
} from './workflow-overdue.js';

@Injectable()
export class WorkflowOverdueScheduler
  implements OnModuleInit, OnModuleDestroy {

  private readonly logger =
    new Logger(WorkflowOverdueScheduler.name);

  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  private cursor = '';

  constructor(
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.WORKFLOW_AUTOMATION_ENABLED === 'true'
    ) {
      this.schedule(1000);
    }
  }

  private schedule(delay: number): void {
    if (this.stopped) return;

    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => {
        this.running = undefined;
        this.schedule(30000);
      });
    }, delay);

    this.timer.unref();
  }

  private async tick(): Promise<void> {
    if (
      this.stopped ||
      process.env.WORKFLOW_AUTOMATION_ENABLED !== 'true'
    ) return;

    try {
      const candidates = await findOverdueWorkflowCandidates(
        this.prisma,
        this.cursor,
      );

      for (const candidate of candidates) {
        if (this.stopped) return;

        try {
          await executeOverdueWorkflow(
            this.prisma, candidate,
          );
        } catch {
          this.logger.warn(
            'Overdue workflow execution failed; next sweep will retry',
          );
        }

        this.cursor = candidate.id;
      }

      if (candidates.length < 20) {
        this.cursor = '';
      }
    } catch {
      this.logger.warn(
        'Overdue workflow scan failed',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;

    if (this.timer) {
      clearTimeout(this.timer);
    }

    await this.running;
  }
}
