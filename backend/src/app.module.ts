import { GlobalSearchModule } from './global-search/global-search.module.js';
import { EmailVerificationModule } from './email-verification/email-verification.module.js';
import { AccountModule } from './account/account.module.js';
import { PasswordRecoveryModule } from './auth/password-recovery.module.js';
import { SprintsModule } from './sprints/sprints.module.js';
import { WorkflowModule } from './workflow-automation/workflow.module.js';
import { AiAssistantModule } from './ai-assistant/ai-assistant.module.js';
import { Module } from '@nestjs/common';
import { QueuesModule } from './queues/queues.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { AppResolver } from './app/app.resolver.js';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module.js';
import { UsersModule } from './users/users.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { AuthModule } from './auth/auth.module.js';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { GqlThrottlerGuard } from './common/guards/gql-throttler.guard.js';
import { validateApiEnv } from './config/env.validation.js';
import { ProjectsModule } from './projects/projects.module.js';
import { formatGraphQLError } from './common/graphql/format-error.js';
import { TasksModule } from './tasks/tasks.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { HealthModule } from './health/health.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { MetricsService } from './observability/metrics.service.js';
import { createGraphqlMetricsPlugin } from './observability/graphql-metrics.plugin.js';
import { createOperationLimitsPlugin, GRAPHQL_OPERATION_LIMITS } from './common/graphql/operation-limits.js';
import { AiPlanningModule } from './ai-planning/ai-planning.module.js';
import { GitHubIntegrationModule } from './github-integration/github-integration.module.js';

import { TaskCommentsModule } from './task-comments/task-comments.module.js';
import { ProjectGeneralModule } from './project-discussions/project-general.module.js';
import { ProjectAnnouncementModule } from './project-discussions/project-announcement.module.js';

@Module({
  imports: [
    TaskCommentsModule,
    ProjectGeneralModule,
    ProjectAnnouncementModule,
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateApiEnv,
    }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 100 }]),
    ObservabilityModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [ObservabilityModule],
      inject: [MetricsService],
      useFactory: (metrics: MetricsService) => ({
        autoSchemaFile: true,
        playground: process.env.NODE_ENV !== 'production',
        context: ({ req }: { req: unknown }) => ({ req }),
        includeStacktraceInErrorResponses: false,
        parseOptions: { maxTokens: GRAPHQL_OPERATION_LIMITS.tokens },
        allowBatchedHttpRequests: false,
        plugins: [createGraphqlMetricsPlugin(metrics), createOperationLimitsPlugin()],
        formatError: (formattedError, error) =>
          formatGraphQLError(
            formattedError,
            error,
            process.env.NODE_ENV === 'production',
          ),
      }),
    }),
    PrismaModule,
    UsersModule,
    OrganizationsModule,
    ProjectsModule,
    AuthModule,
    PasswordRecoveryModule,
    AccountModule,
    GlobalSearchModule,
    EmailVerificationModule,
    TasksModule,
    SprintsModule,
    NotificationsModule,
    DashboardModule,
    HealthModule,
    QueuesModule,
    GitHubIntegrationModule,
    AiPlanningModule,
    WorkflowModule,
    ...(process.env.AI_ASSISTANT_ENABLED === 'true'
      ? [AiAssistantModule]
      : []),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    AppResolver,
    { provide: APP_GUARD, useClass: GqlThrottlerGuard },
  ],
})
export class AppModule {}
