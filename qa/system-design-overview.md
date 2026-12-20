# TaskForge — System Design Overview (Study & QA Reference)

**Author:** Alfaj Hussain (`@al-faj`)
**Purpose:** High-level breakdown of TaskForge's architecture, data flow, reliability patterns, and trade-offs.

## 1. High-Level Architecture

- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS + Apollo Client (deployed as a Render Static Site).
- **Backend API:** Node.js 22 + NestJS 12 exposing a GraphQL API and authenticated Server-Sent Events (SSE) for real-time notifications.
- **Database:** Neon Serverless PostgreSQL 18.7 managed with Prisma 6 ORM.
- **Vector Store (RAG):** `pgvector` 0.8.7 extension on PostgreSQL for tenant-scoped task embeddings.
- **Async Processing:** BullMQ + Upstash managed Redis (TLS) running alongside a transactional outbox dispatcher.
- **External Services:** Google Gemini (AI project analysis & embeddings) and Brevo (transactional email).

## 2. Core Engineering Patterns Used

### A. Multi-Tenant Data Isolation
- Organization roles and project membership are checked at the service layer before every read/write.
- Composite foreign keys enforce that tasks, subtasks, and discussions cannot accidentally cross tenant or project boundaries.

### B. Authentication & Session Security
- Short-lived access tokens stay in browser memory.
- Refresh tokens are hashed in the database and rotated on every refresh to limit replay risk.

### C. Transactional Outbox + BullMQ
- When a task changes, both the task update and an outbox event commit inside **one PostgreSQL transaction**.
- A background dispatcher picks up the outbox record and pushes jobs to BullMQ/Redis for notifications, emails, and reminders.
- **Why it matters:** Prevents lost events if Redis is temporarily down during an API write.

### D. Real-Time Updates via SSE
- Instead of heavy WebSocket infrastructure for one-way notifications, authenticated **Server-Sent Events (SSE)** notify the browser to refetch visible inbox items and automatically reconnect on drops.

### E. AI Privacy, Consent & Quota Control (Forge AI)
- Access checks, project-level consent, user acknowledgment, and quota reservations run *before* calling Google Gemini.
- Revoking consent blocks future AI processing and deletes indexed vectors from `pgvector`.

## 3. Known Trade-offs (Production Profile)
- **Render Free-Tier Cold Starts:** Combined API + worker service sleeps when idle, which can delay initial requests and background reminders until it wakes up.
- **External AI Availability:** Gemini outages return controlled errors so core project management stays usable.
