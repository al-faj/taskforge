# TaskForge — Resume Reference

## Project

**TaskForge | AI-Powered Multi-Tenant Project Management Platform**

### Technology stack

React, TypeScript, NestJS, GraphQL, PostgreSQL, Prisma,
pgvector, Redis, BullMQ, Google Gemini, Docker, GitHub Actions.

### Engineering achievements

- Engineered a full-stack multi-tenant SaaS platform
  supporting task management, Kanban boards, sprint planning,
  project analytics, threaded discussions and live notifications.

- Enforced tenant isolation using role-based authorization,
  project membership validation and PostgreSQL composite
  foreign-key constraints.

- Implemented reliable asynchronous event processing using
  transactional outbox, Redis and BullMQ, with retry,
  recovery and duplicate-delivery protection.

- Developed Forge AI using Google Gemini, bounded project
  context and a separate pgvector-based RAG pipeline with
  consent management, quota enforcement and evidence validation.

- Implemented concurrency controls, transactional updates,
  structured logging, health checks and protected metrics.

- Deployed the application using Render, Neon PostgreSQL,
  Upstash Redis and Brevo, with Docker-based isolated staging
  and automated GitHub Actions CI.

- Recorded 2,423 passing backend and frontend tests
  and 49 successful production database migrations.

## Project links

- [Live application](https://taskforge-frontend-695y.onrender.com)
- [GitHub repository](https://github.com/mahmadnsr/taskforge)
- [System architecture](architecture.md)
- [Database architecture](database.md)
- [Forge AI architecture](forge-ai.md)
- [Engineering decisions](engineering-decisions.md)

## Verification boundaries

The local regression snapshot recorded 1,936 backend and
487 frontend passing tests, excluding some integration
suites from that particular run.

Functional and browser QA passed in isolated local staging.

Selected production workflows and direct Forge AI inference
were separately verified.

Vector-based RAG is implemented, but live production
retrieval has not been independently verified.

Do not claim unsupported performance improvements,
commercial adoption, formal security certification,
or guaranteed production availability.
