<div align="center">

<img src="frontend/src/assets/taskforge-fox.png" alt="TaskForge fox logo" width="112" />

# TaskForge

**Make progress, not just plans.**

AI-powered, multi-tenant project management and collaboration for teams moving work from planning through review.

[Live demo](https://taskforge-frontend-695y.onrender.com) · [Features](#features) · [Architecture](#architecture) · [Local development](#local-development) · [Verification](#verification)

</div>

TaskForge brings project planning, task execution, team discussions, and progress reporting into one workspace. Organization roles and project membership govern access to protected data. Forge AI can answer questions using authorized project context, with explicit consent and usage limits.

## Features

| Area | Implemented capabilities |
| --- | --- |
| Project management | Organizations, invitations, project teams, sprints, timelines, dashboards, and project health |
| Task workflows | List and Kanban views, assignments, priorities, due dates, subtasks, checklists, dependency checks, review submissions, approvals, and change requests |
| Collaboration | Project channels, task discussions, threaded replies, mentions, pinned messages, and announcements |
| Visibility | Workspace search, workload and progress analytics, inbox notifications, authenticated live updates, and deadline reminders |
| Accounts | Role-based authorization, email verification, password recovery, profile photos, and rotating sessions |
| Forge AI | Project-context questions and conversation analysis through Google Gemini, subject to project consent and user acknowledgment |

The core workflows and live Forge AI project analysis have passed production functional checks. GitHub integration, workflow automation, AI planning, and discussion attachments are implemented with separate configuration or feature gates. Their presence in this repository does not establish that they are enabled in the live demo.

## Forge AI

Forge AI has generated answers in production from real project context using **Google Gemini**. Its direct project-analysis path combines database-calculated project metrics with a bounded selection of task records, General messages, task comments, and announcements. Responses can cite the supplied evidence and indicate when the available context is insufficient.

A separate retrieval path indexes task evidence as Gemini embeddings in **pgvector 0.8.7 on Neon Serverless PostgreSQL 18.7**. It retrieves tenant-scoped sources for question answering. Direct project-context analysis and vector retrieval are distinct paths, so a successful direct project answer does not by itself verify live vector retrieval.

Project access checks, project-level privacy consent, user acknowledgment, and quota reservations apply before provider requests. Revoking consent prevents further processing and removes indexed vectors. Provider errors return controlled failures. Google Gemini can be temporarily unavailable, so an AI request may fail even while the rest of the workspace remains usable.

## Architecture

The production frontend is a **Render Static Site**. A **Render Web Service** runs a combined supervisor that starts the NestJS API and BullMQ worker processes. Neon hosts the PostgreSQL database and pgvector extension. Upstash provides managed Redis over TLS for BullMQ. Brevo handles transactional email through its HTTPS API.

```mermaid
flowchart LR
    Browser[React + Apollo Client - Render Static Site] -->|GraphQL over HTTPS| API[NestJS GraphQL API]
    API -->|Authenticated SSE notifications| Browser

    subgraph Render[Render Web Service - combined process]
        API
        Worker[BullMQ worker + outbox dispatcher]
    end

    subgraph Neon[Neon managed database]
        DB[(PostgreSQL 18.7 via Prisma)]
        Vector[(pgvector 0.8.7)]
    end

    Queue[(Upstash Redis with TLS)]
    Gemini[Google Gemini]
    Brevo[Brevo transactional email]

    API -->|Queries and transactions| DB
    API -->|Direct bounded project evidence| Gemini
    API -->|Tenant-scoped vector retrieval| Vector
    API -->|Answers and embeddings| Gemini
    DB -->|Transactional outbox records| Worker
    Worker -->|BullMQ jobs| Queue
    Queue -->|Job delivery| Worker
    Worker -->|State and heartbeat| DB
    Worker -->|Embedding jobs| Gemini
    Worker -->|HTTPS API| Brevo
    API -->|HTTPS API| Brevo
```

The diagram shows the production services and data flows. PostgreSQL and pgvector are database technologies hosted by Neon. Redis is a queue dependency hosted by Upstash. The self-hosted Docker Compose profile uses separate API and worker services with separately provisioned infrastructure. The root Compose file and isolated staging stack are local development and verification environments.

### Engineering highlights

- Tenant-scoped service checks and composite foreign keys protect organization and project relationships. Role-based authorization controls invitations, team management, assignments, and reviews.
- Refresh tokens are stored as hashes and rotated on refresh. Short-lived access tokens are held in browser memory.
- Task changes and outbox events commit in one PostgreSQL transaction. The dispatcher and BullMQ worker process notifications, reminders, and delivery asynchronously.
- Conditional updates prevent competing task-review decisions. Project-level locking prevents dependency cycles and inconsistent blocked-task transitions.
- Authenticated Server-Sent Events signal notification changes. The client refetches visible inbox data and reconnects after interruptions.
- Structured logging, request IDs, readiness checks, worker heartbeat, and protected metrics support operations. AI consent and quota checks constrain provider use.

## Technology stack and infrastructure

| Layer | Technology or managed provider |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Apollo Client, Render Static Site |
| Backend | Node.js 22, NestJS 12, GraphQL, Server-Sent Events, Render Web Service |
| Production database | Neon Serverless PostgreSQL 18.7, Prisma 6 |
| Vector storage | pgvector 0.8.7 extension on Neon PostgreSQL |
| Jobs and queue transport | BullMQ, transactional outbox, Upstash managed Redis with TLS |
| AI and email | Google Gemini, Brevo transactional email |
| Local infrastructure | Docker Compose, PostgreSQL with pgvector, Redis, Mailpit |

## Local development

Use Node.js 22 and pnpm 10.34.5. Set up an isolated PostgreSQL 18 database with pgvector, authenticated Redis, and a local SMTP sink such as Mailpit. The migration history requires the `vector` extension even when AI is disabled.

1. Install dependencies.

   ```bash
   (cd backend && pnpm install --frozen-lockfile)
   (cd frontend && pnpm install --frozen-lockfile)
   ```

2. Copy [the backend environment template](backend/.env.example) to `backend/.env`. Point `DATABASE_URL` and `DATABASE_URL_UNPOOLED` at the same local database, using a direct connection for the latter. Configure local Redis and mail settings, and generate independent secrets. Keep secrets out of frontend build variables and version control.
3. Generate Prisma Client and apply migrations.

   ```bash
   (cd backend && pnpm run prisma:generate && pnpm exec prisma migrate deploy)
   (cd backend && pnpm exec prisma migrate status)
   ```

4. Start the API, worker, and frontend in separate terminals.

   ```bash
   (cd backend && pnpm start:dev)
   (cd backend && pnpm start:worker:dev)
   (cd frontend && pnpm dev)
   ```

Open `http://localhost:5173`. The default GraphQL endpoint is `http://localhost:3000/graphql`. See [isolated Docker staging](staging/README.md) for a local end-to-end environment.

## Verification

The **15 December 2026 local regression snapshot** passed **1,936 backend tests and 487 frontend tests, totaling 2,423**. Some integration suites were excluded from this particular snapshot. Targeted reruns are separate from those totals. See the [testing guide](docs/testing.md) for suite scope and commands.

All **49 production database migrations** were reported successful. Functional QA and Chrome browser QA passed in isolated local staging. Selected workflows were separately verified on the deployed application. Live Forge AI project analysis generated answers from real project context. These production results and the exact Neon PostgreSQL and pgvector versions are release facts supplied for this documentation update. The repository contains the implementation and migration history, but it does not contain a reproducible production QA record or provider version output for independent confirmation.

## Deployment and operations

The live topology uses a Render Static Site for the frontend, a Render Web Service running the combined API and worker processes, Neon Serverless PostgreSQL 18.7 with pgvector 0.8.7 for database and vector storage, Upstash managed Redis with TLS for BullMQ, Brevo for transactional email, and Google Gemini for AI. Render free-tier cold starts can delay API requests. When the web service sleeps, its worker cannot run continuously, so background jobs and reminders can be delayed until it wakes.

The [Render deployment guide](docs/render-free.md) describes this cloud profile. The [deployment runbook](docs/deployment.md) covers migrations, health checks, and rollback. The [self-hosted Compose plan](docs/release.md) and [production manifest](deploy/production/compose.yaml) document a separate deployment architecture with independently provisioned PostgreSQL and Redis. Local Docker infrastructure does not represent the Neon or Upstash production services.

## Product screenshots

Screenshots captured from the deployed application.
Personal information has been redacted for privacy.

### Dashboard

<img src="docs/screenshots/dashboard-dark.webp" alt="TaskForge workspace dashboard" width="100%" />

### Team collaboration

<img src="docs/screenshots/discussions.webp" alt="Project discussions and collaboration" width="100%" />

### Forge AI

<img src="docs/screenshots/forge-ai.webp" alt="Forge AI project analysis with supporting evidence" width="100%" />

<details>
<summary>Explore more product screens</summary>

### Landing page

<img src="docs/screenshots/home.webp" alt="TaskForge landing page" width="100%" />

### Projects

<img src="docs/screenshots/projects.webp" alt="Project management workspace" width="100%" />

### Tasks

<img src="docs/screenshots/tasks.webp" alt="Task management interface" width="100%" />

### Mobile experience

<p align="center">
  <img src="docs/screenshots/mobile-dashboard.webp" alt="Mobile dashboard" width="42%" />
  <img src="docs/screenshots/mobile-discussions.webp" alt="Mobile discussions" width="42%" />
</p>

</details>

## Engineering documentation

- [Forge AI — Technical Architecture](docs/forge-ai.md)

[Architecture](docs/architecture.md) · [Database](docs/database.md) · [Security policy](SECURITY.md) · [Testing](docs/testing.md) · [Performance](docs/performance.md) · [Deployment](docs/deployment.md) · [Engineering decisions](docs/engineering-decisions.md) · [Changelog](CHANGELOG.md)

## Author

[LinkedIn](https://www.linkedin.com/in/md-ahmad-ansari/) · [GitHub](https://github.com/mahmadnsr)
