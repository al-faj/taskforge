# Database Architecture

TaskForge uses PostgreSQL with Prisma ORM. The
[Prisma schema](../backend/prisma/schema.prisma) contains the full data model,
including collaboration, sprint planning, integrations and workflow automation.
The diagram below focuses on core workspace and task relationships.

## Entity Relationship Diagram

```mermaid
erDiagram
    User ||--o{ OrganizationMember : joins
    User ||--o{ RefreshToken : owns
    User ||--o{ OrganizationInvitation : sends
    User ||--o{ Project : creates
    User ||--o{ Notification : receives
    User ||--o{ TaskReminder : receives

    Organization ||--o{ OrganizationMember : contains
    Organization ||--o{ OrganizationInvitation : issues
    Organization ||--o{ Project : owns
    Organization ||--o{ Notification : scopes
    Organization ||--o{ TaskReminder : scopes

    OrganizationMember ||--o{ ProjectMember : participates
    OrganizationMember ||--o{ Task : creates
    OrganizationMember ||--o{ TaskComment : authors

    Project ||--o{ ProjectMember : contains
    Project ||--o{ Task : contains

    ProjectMember o|--o{ Task : assigned
    Task o|--o{ Task : subtasks

    Task ||--o{ TaskDependency : depends
    Task ||--o{ TaskDependency : blocks
    Task ||--o{ TaskChecklistItem : contains
    Task ||--o{ TaskActivity : records
    Task ||--o{ TaskComment : contains
    Task ||--o{ Notification : generates
    Task ||--o{ TaskReminder : schedules

    TaskReminder o|--o| Notification : generates

    OutboxEvent {
        string id PK
        string eventType
        json payload
        datetime publishedAt
        int attempts
        datetime nextAttemptAt
    }
```

## Model Organization

| Domain | Models |
| --- | --- |
| Identity | User, RefreshToken |
| Multi-tenancy | Organization, OrganizationMember, OrganizationInvitation |
| Projects | Project, ProjectMember |
| Tasks | Task, TaskDependency, TaskChecklistItem, TaskActivity, TaskComment |
| Background processing | Notification, OutboxEvent, TaskReminder |

## Tenant Isolation

OrganizationMember connects users to organizations and stores
organization-specific roles.

ProjectMember connects organization members to projects.
Composite foreign keys enforce organization consistency.

Tasks reference their owning project and organization.
Subtask and dependency relationships enforce matching
organization and project identifiers.

Application-level authorization complements database constraints.
Database relationships alone do not replace authorization checks.

## Task Lifecycle

```mermaid
stateDiagram-v2
    [*] --> TODO
    TODO --> IN_PROGRESS
    IN_PROGRESS --> IN_REVIEW
    IN_REVIEW --> DONE : Approved
    IN_REVIEW --> IN_PROGRESS : Changes requested
```

This diagram represents the standard employee submission
and managerial review workflow.

## Database Integrity

- Unique organization membership per user and organization.
- Unique project membership per user and project.
- Task assignment references an existing project member.
- Composite foreign keys enforce subtask and dependency scope.
- Composite primary key prevents duplicate dependency edges.
- Unique reminder identity prevents duplicate reminder records.
- Task soft deletion preserves activity history.
- Restrictive foreign keys protect referenced records.

## Indexing Strategy

Indexes support common access patterns:

- Organization and project filtering.
- Task status, priority, assignee, and deadline queries.
- Task listing and activity history pagination.
- Notification retrieval and unread counts.
- Refresh-token expiration queries.
- Pending outbox event processing.
- Reminder scheduling and processing.

## Transactional Outbox

OutboxEvent stores durable event records with publication,
retry, and locking metadata.

Business changes and corresponding outbox events are written
within the same PostgreSQL transaction.

The dispatcher publishes pending events to BullMQ, allowing
background processing to recover from temporary failures.

OutboxEvent has no direct foreign-key relationship to business
entities in the Prisma schema. Event-specific references are
carried in its JSON payload.

## Security Considerations

- Passwords and refresh tokens are stored as hashes.
- Invitation tokens are stored as hashes.
- Database credentials are supplied through environment variables.
- Backend services enforce tenant and project authorization.
- Soft deletion and restrictive relationships protect task history.

## Engineering Trade-offs

- Composite foreign keys improve data integrity but increase
  schema and migration complexity.
- Soft deletion preserves history but requires consistent
  filtering in application queries.
- Additional indexes improve targeted reads but consume storage
  and introduce write overhead.
- Transactional outbox improves event reliability but introduces
  asynchronous processing and eventual consistency.

## Source of Truth

- [Prisma schema](../backend/prisma/schema.prisma)
- [SQL migrations](../backend/prisma/migrations/)
- [System architecture](architecture.md)

Migration-level constraints and application-level authorization
must be reviewed alongside the Prisma schema.


## Managed database infrastructure

The deployed environment uses Neon Serverless PostgreSQL
18.7 with pgvector 0.8.7.

PostgreSQL remains the authoritative application data store.
Prisma manages schema migrations and relational data access.

The verified production release recorded 49 successful
database migrations.

## Extended domain models

| Domain | Models |
| --- | --- |
| Sprint planning | Sprint, SprintTask |
| Project communication | ProjectGeneralMessage, ProjectAnnouncement |
| Discussion moderation | TaskCommentReport, TaskCommentModerationEvent |
| Attachments | DiscussionAttachment |
| Account security | PasswordResetToken, EmailVerificationToken |
| Profile data | UserAvatar |
| AI retrieval | AiAssistantTaskEmbedding |
| AI consent | AiAssistantProjectPolicy |
| AI quotas | AiAssistantProviderQuota |
| AI planning | AiPlanningDraft, AiPlanningDraftVersion, AiPlanningJob, AiUsageBucket, AiProviderDispatch |
| Workflow automation | WorkflowRule, WorkflowExecution |
| GitHub integration | GitHubConnectionAttempt, GitHubInstallation, GitHubRepository, GitHubProjectRepository, GitHubWebhookDelivery, GitHubContribution, GitHubTaskContribution |

Model availability does not imply that every corresponding
integration is enabled in the deployed environment.

## Vector storage and AI integrity

Task embeddings use 768-dimensional vectors stored through
pgvector. Vector inputs are validated for dimensions, finite
values and nonzero magnitude before L2 normalization.

Project AI consent is stored with a revision identifier.
Disabling consent deletes the corresponding task embeddings
within the policy update transaction.

AI usage accounting uses conditional PostgreSQL upserts to
enforce application-defined quota limits under concurrency.

Vector similarity does not replace tenant authorization.
Project access and consent must be validated independently.

Retrieved evidence is checked against current task data
before and after external answer generation.
