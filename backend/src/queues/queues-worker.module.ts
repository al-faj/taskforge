import { EmailVerificationWorkerModule } from '../email-verification/email-verification-worker.module.js';
import { PasswordRecoveryWorkerModule } from '../auth/password-recovery-worker.module.js';
import { WorkflowOverdueScheduler } from '../workflow-automation/workflow-overdue.scheduler.js';
import { AiAssistantWorkerModule } from '../ai-assistant/ai-assistant-worker.module.js';
import { GitHubReconciliationModule } from '../github-integration/github-reconciliation.module.js';
import { GitHubWebhookWorkerModule } from '../github-integration/github-webhook-worker.module.js';
import { GitHubWebhookRecoveryService } from '../github-integration/github-webhook-recovery.service.js';
import { GitHubWebhookRecoveryScheduler } from '../github-integration/github-webhook-recovery.scheduler.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateWorkerEnv } from '../config/env.validation.js';
import { QueuesModule } from './queues.module.js';
import { QueuesProcessor } from './queues.processor.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { OutboxDispatcherService } from '../outbox/outbox-dispatcher.service.js';
import { EmailModule } from '../email/email.module.js';
import { TaskRemindersModule } from '../task-reminders/task-reminders.module.js';
import { WorkerHeartbeatService } from '../worker-heartbeat/worker-heartbeat.service.js';
import { AiPlanningWorkerModule } from '../ai-planning/ai-planning-worker.module.js';
import { aiPlannerEnabled } from '../ai-planning/ai-planning.constants.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateWorkerEnv,
    }),
    QueuesModule,
    PasswordRecoveryWorkerModule,
    EmailVerificationWorkerModule,
    PrismaModule,
    EmailModule,
    TaskRemindersModule,
    ...(aiPlannerEnabled() ? [AiPlanningWorkerModule] : []),
    ...(process.env.AI_ASSISTANT_ENABLED === 'true'
      ? [AiAssistantWorkerModule]
      : []),
    ...(
      process.env.GITHUB_INTEGRATION_ENABLED === 'true' &&
      process.env.GITHUB_WEBHOOK_ENABLED === 'true'
        ? [GitHubWebhookWorkerModule, GitHubReconciliationModule]
        : []
    ),

  ],
  providers: [
    QueuesProcessor,
    OutboxDispatcherService,
    WorkflowOverdueScheduler,
    WorkerHeartbeatService,
    GitHubWebhookRecoveryService,
    GitHubWebhookRecoveryScheduler,
  ],
})
export class QueuesWorkerModule {}
