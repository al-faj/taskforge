<div align="center">

<img src="frontend/src/assets/taskforge-bee.webp" alt="TaskForge logo" width="150" />

# TaskForge

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?logo=nestjs&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![GraphQL](https://img.shields.io/badge/GraphQL-E10098?logo=graphql&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-2D3748?logo=prisma&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)

**Multi-tenant project management with task reviews, team discussions and live notifications.**

TaskForge takes work from sprint planning through approval. Teams can track
dependencies on a Kanban board, discuss a task in context and review workloads
across projects. The API enforces organization and project permissions on each
protected operation.

[Features](#features) · [Architecture](#architecture) · [Local setup](#local-setup) · [Verification](#release-verification) · [Deployment](docs/release.md)

</div>

<img src="docs/screenshots/dashboard-dark.webp" alt="TaskForge workspace dashboard with project and task progress" width="100%" />

## Features

| Area | Capabilities |
| --- | --- |
| Workspaces | Organization membership, invitations, project teams and role-based access for admins, managers and employees |
| Planning | Sprint boards, timelines, priorities, due dates, subtasks, checklists and dependency cycle prevention |
| Task workflow | List and Kanban views, assignments, review submissions, approvals, change requests and activity history |
| Collaboration | Project discussions, threaded replies, mentions, pinned messages, task comments and announcements |
| Visibility | Workspace search, project health, workload analytics, live inbox updates and deadline reminders |
| Accounts | Email verification, password recovery, rotating refresh tokens and profile photos |

GitHub integration, workflow automation, AI planning and project Q&A have
separate configuration gates. The production profile leaves them disabled.
Discussion attachments are limited to development.

<details>
<summary>More screenshots</summary>

[Home](docs/screenshots/home.webp) · [Light theme](docs/screenshots/dashboard-light.webp) · [Mobile](docs/screenshots/mobile-dashboard.webp) · [Projects](docs/screenshots/projects.webp) · [Tasks](docs/screenshots/tasks.webp) · [Task details](docs/screenshots/task-details.webp) · [Analytics](docs/screenshots/analytics.webp) · [Members](docs/screenshots/members.webp) · [Inbox](docs/screenshots/inbox.webp)

</details>

## Architecture

TaskForge is a modular NestJS application with a separate background worker.
The API and worker share a backend image and run independent processes.

```mermaid
flowchart LR
    UI[React + Apollo Client] -->|GraphQL| API[NestJS API]
    API -->|Server-Sent Events| UI
    API -->|Prisma transactions| DB[(PostgreSQL + pgvector)]
    API -->|Cache and jobs| Redis[(Redis + BullMQ)]
    DB -->|Pending outbox events| W[Worker and outbox dispatcher]
    W -->|Enqueue and consume jobs| Redis
    W -->|Processing state| DB
    W -->|Heartbeat| Redis
    W --> Mail[SMTP or Brevo]
    API --> Mail
```

- **Tenant isolation** combines organization and project membership checks with
  composite foreign keys. A task assignee must belong to the same project.
- **Concurrent reviews** use conditional status updates so competing decisions
  cannot both succeed. Employees submit work for approval or receive requests
  for changes.
- **Background processing** records task changes and outbox events in one
  PostgreSQL transaction. A dispatcher publishes pending events to BullMQ.
  Workers track reminder and delivery state to limit duplicate sends.
- **Sessions** use bcrypt password hashing, short-lived JWTs and hashed,
  rotating refresh tokens. The browser holds access tokens in memory and
  refresh tokens in session storage.
- **Operations** include structured logs, request IDs, readiness probes,
  a Redis worker heartbeat and bearer-protected Prometheus metrics.

## Technology stack

| Layer | Tools |
| --- | --- |
| Web | React 19, TypeScript, Vite, Tailwind CSS, Apollo Client |
| API | Node.js 22, NestJS 12, GraphQL, Apollo Server, Server-Sent Events |
| Storage | PostgreSQL 18, pgvector, Prisma 6 |
| Background jobs | Redis 7, BullMQ, transactional outbox |
| Delivery | Docker Compose, Nginx, GitHub Actions, pnpm |
| Tests | Vitest, PostgreSQL and Redis integration tests, Chrome browser smoke tests |

## Local setup

Use Node.js 22, pnpm 10.34.5, a dedicated PostgreSQL 18 database with
pgvector available, authenticated Redis and a local SMTP sink such as Mailpit.
The migration history requires `vector` even with AI disabled.
Use fresh development services isolated from existing data.

1. Install dependencies from the repository root.

   ```bash
   (cd backend && pnpm install --frozen-lockfile)
   (cd frontend && pnpm install --frozen-lockfile)
   ```

2. Create `backend/.env` from [the backend template](backend/.env.example)
   if the file is absent. Set both database URLs to the same local database,
   using a direct connection for `DATABASE_URL_UNPOOLED`. Configure Redis
   credentials and the SMTP sink. Generate independent random values for
   `JWT_ACCESS_SECRET` and `METRICS_ACCESS_TOKEN` of at least 32 characters
   each. Leave `TRUST_PROXY` unset for direct local access.
3. Confirm the database target. Generate the Prisma client and apply the
   repository migrations once.

   ```bash
   (cd backend && pnpm run prisma:generate && pnpm exec prisma migrate deploy)
   (cd backend && pnpm exec prisma migrate status)
   ```

4. Run each line in a separate terminal from the repository root.

   ```bash
   (cd backend && pnpm start:dev)
   (cd backend && pnpm start:worker:dev)
   (cd frontend && pnpm dev)
   ```

Open [the app](http://localhost:5173) and register a local workspace.
The default GraphQL endpoint is `http://localhost:3000/graphql`. If ports
change, align `CORS_ORIGINS`, `FRONTEND_URL` and the public frontend setting
`VITE_GRAPHQL_URL`. Keep secrets out of Vite variables and version control.

For Docker-based verification see [isolated staging](staging/README.md).
Use a fresh staging project and volumes. Preserve older PostgreSQL installations
separately when switching database images.

## Release verification

Local release snapshot on **15 December 2026**. The test totals and audit
results come from the completed project checks. The release smoke run used
local Docker images, a development-mode API and two synthetic organizations.

| Check | Result |
| --- | --- |
| Backend and frontend suites | 1,871 backend and 459 frontend tests passed, 2,330 total |
| Dependency audit | 0 known vulnerabilities reported at audit time |
| Database | All 49 migrations applied to a fresh PostgreSQL 18 database with pgvector |
| Desktop Chrome | Login, dashboards, task creation and status change, project messages, task comments, reload and logout passed |
| Tenant boundary | Owner queries succeeded. A separate tenant received `FORBIDDEN` on both task and discussion reads and could not open a foreign workspace link |
| Operations | Frontend route, API liveness, PostgreSQL and Redis readiness, worker heartbeat and metrics access checks passed |
| Recovery | Docker hardening and PostgreSQL, Redis and BullMQ recovery verified in prior local checks |

## Production deployment

For the existing zero-cost Render, Neon and Upstash setup, use the
[Render Free deployment guide](docs/render-free.md).

For a self-hosted release, see the [Compose hosting plan and checklist](docs/release.md).
The [production manifest](deploy/production/compose.yaml) runs the frontend,
API and persistent BullMQ worker. Provision the TLS proxy, PostgreSQL 18 with
pgvector, authenticated Redis with TLS and Brevo separately. The root Compose
file is for local development. GitHub Actions checks the source. Publishing
images and deploying require separate approval.

Live mail delivery, target capacity, TLS and recovery still require
environment-specific verification. The [deployment runbook](docs/deployment.md)
covers migration sequencing, health checks and rollback.

### Running tests

With dependencies and generated clients in place, run the self-contained checks
from the repository root. Use isolated services for database and queue tests.

```bash
(cd backend && pnpm exec vitest run --exclude 'src/auth/token.service.integration.spec.ts' --exclude 'src/task-reminders/task-reminder.integration.spec.ts')
(cd frontend && pnpm test)
```

[GitHub Actions](.github/workflows/ci.yml) also runs lint, builds and integration
checks against dedicated PostgreSQL and Redis services. See the
[testing guide](docs/testing.md) for test scope and setup.

## Engineering documentation

[Architecture](docs/architecture.md) · [Database](docs/database.md) · [Engineering decisions](docs/engineering-decisions.md) · [Performance benchmarks](docs/performance.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

## Author

[LinkedIn](https://www.linkedin.com/in/md-ahmad-ansari/) · [GitHub](https://github.com/mahmadnsr)
