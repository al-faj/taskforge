# GitHub integration Phase 1 design

This document is a proposal for approval. Phase 1 does not change the Prisma
schema, run a migration, expose a callback or webhook route, call GitHub, or
change task state.

## Boundary and permissions

`GitHubIntegrationModule` is a separate backend module. The API will own the
future authenticated connection flow and webhook ingress; the existing worker,
outbox, BullMQ connection, activity service patterns, and Prisma service will
be reused for asynchronous processing. GitHub is disabled when
`GITHUB_INTEGRATION_ENABLED` is omitted or `false`.

The GitHub App should initially request only:

- repository Metadata: read (GitHub supplies this mandatory permission);
- repository Contents: read, needed for push/commit metadata;
- organization Members: read, used only to prove that the connecting user is
  an active organization owner for organization installations;
- events: `push`, `installation`, `installation_repositories`, and lifecycle
  suspension/deletion events needed to keep access current.

No checks, issues, pull request, administration, or contents write permission
is proposed. Pull request read access must be a later, explicit scope decision.
Outbound requests must use fixed `https://github.com` and
`https://api.github.com` origins, fixed endpoint templates, bounded timeouts and
response sizes, and redirect rejection. Neither webhook data nor configuration
may supply a destination URL.

## Installation ownership verification

The callback's `installation_id`, `setup_action`, and `state` are untrusted
inputs. The proposed flow is:

1. An authenticated TaskForge organization `ADMIN` starts the connection.
   Store only a SHA-256 hash of a random 256-bit, single-use state value in a
   `GitHubConnectionAttempt`, bound to `(organizationId, requestedByUserId)`,
   with a short expiry.
2. Redirect to the fixed GitHub App installation URL derived from the validated
   app slug. On callback, atomically consume the matching state record. State
   proves flow continuity only; it does not prove installation ownership.
3. Complete GitHub App user authorization and hold the resulting user access
   token only in memory. Resolve the GitHub user ID from GitHub, then require
   the claimed installation to appear in `GET /user/installations`.
4. Require `GET /user/installations/{installation_id}/repositories` to return
   each repository being connected and inspect its reported user permission.
   For a user-account installation, the installation account ID must equal the
   authenticated GitHub user ID. For an organization installation, require the
   authenticated-user organization-membership response to be `active` with
   role `admin` (GitHub organization owner). Repository membership alone is not
   sufficient authority to bind an entire installation to a TaskForge tenant.
5. Independently authenticate as the app, fetch the installation by ID, and
   cross-check app identity, account ID/type, suspension state,
   `repository_selection`, exact read-only permissions, and repository IDs.
6. In a serializable transaction, re-check the TaskForge `ADMIN` membership,
   claim the globally unique GitHub installation ID, write tenant-scoped rows,
   and consume the attempt. A uniqueness conflict means the installation is
   already owned by another TaskForge tenant and reveals no tenant identity.
7. Discard the GitHub user token. Mint installation tokens only on demand,
   narrowed to the repository IDs and `contents: read`; keep them in process
   memory no longer than their GitHub expiry and never persist or log them.

Disconnect, installation deletion, suspension, repository removal, and
permission changes disable access immediately. Reconnection requires a new
attempt and the same GitHub-side proof.

## Proposed Prisma schema

GitHub numeric identifiers are stored as canonical decimal strings to avoid
JavaScript precision and GraphQL `BigInt` serialization hazards. This is a
proposal only; relation back-fields on `Organization`, `OrganizationMember`,
`Project`, and `Task` are omitted below for brevity.

```prisma
enum GitHubInstallationStatus {
  ACTIVE
  SUSPENDED
  DELETED
}

enum GitHubRepositoryStatus {
  ACTIVE
  REMOVED
}

enum GitHubWebhookStatus {
  RECEIVED
  QUEUED
  PROCESSING
  PROCESSED
  IGNORED
  FAILED
  DEAD_LETTER
}

enum GitHubTaskLinkKind {
  COMMIT
  BRANCH
  PULL_REQUEST
}

enum GitHubTaskLinkSource {
  MANUAL
  VERIFIED_REFERENCE
}

model GitHubConnectionAttempt {
  id                String   @id @default(uuid())
  organizationId    String
  requestedByUserId String
  stateHash         String   @unique
  expiresAt         DateTime
  consumedAt        DateTime?
  createdAt         DateTime @default(now())

  organization Organization       @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  requestedBy  OrganizationMember @relation(fields: [requestedByUserId, organizationId], references: [userId, organizationId], onDelete: Cascade)

  @@index([organizationId, expiresAt])
  @@index([expiresAt, consumedAt])
}

model GitHubInstallation {
  id                   String                   @id @default(uuid())
  organizationId       String
  githubInstallationId String                   @unique
  githubAccountId      String
  accountLogin         String
  accountType          String
  repositorySelection  String
  permissions          Json
  status               GitHubInstallationStatus @default(ACTIVE)
  connectedByUserId    String
  suspendedAt          DateTime?
  deletedAt            DateTime?
  createdAt            DateTime                 @default(now())
  updatedAt            DateTime                 @updatedAt

  organization Organization       @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  connectedBy  OrganizationMember @relation(fields: [connectedByUserId, organizationId], references: [userId, organizationId], onDelete: Restrict)
  repositories GitHubRepository[]
  deliveries   GitHubWebhookDelivery[]

  @@unique([id, organizationId])
  @@index([organizationId, status])
  @@index([githubAccountId, status])
}

model GitHubRepository {
  id                 String                 @id @default(uuid())
  organizationId     String
  installationId     String
  githubRepositoryId String                 @unique
  ownerLogin         String
  name               String
  defaultBranch      String?
  isPrivate          Boolean
  isArchived         Boolean                @default(false)
  status             GitHubRepositoryStatus @default(ACTIVE)
  removedAt          DateTime?
  createdAt          DateTime               @default(now())
  updatedAt          DateTime               @updatedAt

  installation GitHubInstallation        @relation(fields: [installationId, organizationId], references: [id, organizationId], onDelete: Cascade)
  projects     GitHubProjectRepository[]
  taskLinks    GitHubTaskLink[]

  @@unique([id, organizationId])
  @@index([organizationId, installationId, status])
  @@index([organizationId, ownerLogin, name])
}

model GitHubIdentity {
  id             String    @id @default(uuid())
  organizationId String
  userId         String
  githubUserId   String
  githubLogin    String
  verifiedAt     DateTime
  revokedAt      DateTime?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  member OrganizationMember @relation(fields: [userId, organizationId], references: [userId, organizationId], onDelete: Cascade)

  @@unique([organizationId, userId])
  @@unique([organizationId, githubUserId])
  @@index([organizationId, revokedAt])
}

model GitHubProjectRepository {
  organizationId  String
  projectId       String
  repositoryId    String
  connectedByUserId String
  createdAt       DateTime @default(now())

  project     Project            @relation(fields: [projectId, organizationId], references: [id, organizationId], onDelete: Cascade)
  repository  GitHubRepository   @relation(fields: [repositoryId, organizationId], references: [id, organizationId], onDelete: Cascade)
  connectedBy OrganizationMember @relation(fields: [connectedByUserId, organizationId], references: [userId, organizationId], onDelete: Restrict)
  taskLinks   GitHubTaskLink[]

  @@id([organizationId, projectId, repositoryId])
  @@index([organizationId, repositoryId])
}

model GitHubTaskLink {
  id              String                   @id @default(uuid())
  organizationId  String
  projectId       String
  taskId          String
  repositoryId    String
  kind            GitHubTaskLinkKind
  externalId      String
  source          GitHubTaskLinkSource
  createdByUserId String
  createdAt       DateTime                 @default(now())

  task       Task                    @relation(fields: [taskId, organizationId, projectId], references: [id, organizationId, projectId], onDelete: Cascade)
  repository GitHubRepository        @relation(fields: [repositoryId, organizationId], references: [id, organizationId], onDelete: Cascade)
  projectRepo GitHubProjectRepository @relation(fields: [organizationId, projectId, repositoryId], references: [organizationId, projectId, repositoryId], onDelete: Cascade)
  createdBy  OrganizationMember      @relation(fields: [createdByUserId, organizationId], references: [userId, organizationId], onDelete: Restrict)

  @@unique([organizationId, repositoryId, kind, externalId, taskId])
  @@index([organizationId, taskId, createdAt])
}

model GitHubWebhookDelivery {
  id               String              @id @default(uuid())
  organizationId   String
  installationId   String
  githubDeliveryId String              @unique
  eventName        String
  action           String?
  rawBody           Bytes
  bodySha256        String
  status            GitHubWebhookStatus @default(RECEIVED)
  attempts          Int                 @default(0)
  nextAttemptAt     DateTime            @default(now())
  lockedAt          DateTime?
  lockedBy          String?
  processedAt       DateTime?
  lastErrorCode     String?
  receivedAt        DateTime            @default(now())

  installation GitHubInstallation @relation(fields: [installationId, organizationId], references: [id, organizationId], onDelete: Restrict)

  @@unique([id, organizationId])
  @@index([status, nextAttemptAt, receivedAt])
  @@index([organizationId, installationId, receivedAt(sort: Desc)])
  @@index([lockedAt])
}
```

The final migration should also add check constraints for canonical numeric
GitHub IDs, bounded event/action/error fields, SHA-1 commit identifiers where
applicable, and bounded raw payload size at ingress. Raw webhook bodies have a
short retention period and are never returned through GraphQL. Signatures,
OAuth codes, user tokens, installation tokens, author emails, and arbitrary
GitHub-provided URLs are not stored.

## Durable delivery and task semantics

After raw-body HMAC verification, resolve `installation.id` through the global
unique installation mapping. Unknown installations are acknowledged without
persisting their payload. For a known installation, write the delivery and an
existing `OutboxEvent` in one transaction. The existing dispatcher publishes a
deterministic `github-delivery-<delivery UUID>` BullMQ job; the worker reloads
the record by `(id, organizationId)`, conditionally claims it, and uses bounded
exponential retries plus stale-lock recovery. `githubDeliveryId` deduplicates
redelivery before queueing. Exhausted work becomes `DEAD_LETTER` for explicit
operator replay.

A repository must first be connected to a project. A task artifact link then
references the task's `(id, organizationId, projectId)` and that same
project/repository tuple, so a link cannot cross a tenant or project. Automatic
references must use a strict TaskForge marker and a repository already linked
to that project. External URLs are constructed for display from validated
owner/name plus fixed GitHub origins; they are never fetched.

`GitHubIdentity` is an explicit, per-organization mapping established through
GitHub user authorization and stable GitHub numeric user ID. Commit author
email and mutable login are display/evidence only and never select a TaskForge
employee. Ambiguous or unmapped actors remain unmapped.

GitHub activity may append tenant-scoped task activity such as
`GITHUB_COMMIT_LINKED`, but it must not mutate checklist items, task status,
approval activity, progress, or analytics completion counts. The existing
`TODO -> IN_PROGRESS -> IN_REVIEW -> DONE` workflow and manager/admin approval
remain the only completion authority.

## Decisions required before Phase 2

1. Approve the organization Members: read permission needed for the owner check.
   If it is unacceptable, Phase 2 must fail closed for organization
   installations and initially support user-account installations only.
2. Confirm initial scope: push/commit only (recommended) or add Pull requests:
   read and the `pull_request` event.
3. Approve raw webhook retention (recommended: 7 days processed, 30 days failed)
   and whether database/platform encryption at rest is sufficient or an
   application envelope-encryption key is required.
4. Approve exact roles for project/repository and task/artifact linking
   (recommended: organization ADMIN or authorized project MANAGER; never a
   repository event by itself).
