## TaskForge | Multi-tenant project management platform

- Built a full-stack project management platform with React, TypeScript, NestJS and GraphQL, supporting Kanban boards, sprint planning, task reviews and threaded discussions.
- Enforced tenant isolation with role-based access control, project membership checks and PostgreSQL composite foreign keys. Verified cross-tenant access denial in Chrome and GraphQL.
- Implemented a transactional outbox with Prisma, Redis and BullMQ to recover pending events after outages and limit duplicate reminder emails.
- Verified 2,330 passing backend and frontend tests and 49 database migrations. Validated Docker health checks, worker heartbeats and access controls for Prometheus metrics.
