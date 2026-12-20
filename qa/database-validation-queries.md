# TaskForge — Database Manual Testing & Validation Checklist

**Author:** Alfaj Hussain (`@al-faj`)
**Database Stack:** PostgreSQL 18.7 (Neon Serverless) + Prisma 6 + pgvector 0.8.7
**Scope:** Multi-tenant integrity, task workflows, transactional outbox, and AI privacy cleanup.

> **Note:** Exact table/column names should be cross-checked against `backend/prisma/schema.prisma` before executing against a staging or local PostgreSQL instance.

## 1. Test Checklist

| Check ID | Area | Validation Goal | Expected Result | Status |
| --- | --- | --- | --- | --- |
| DB-01 | Users & Auth | No duplicate user emails (case-insensitive) | 0 duplicate rows returned | Pending |
| DB-02 | Refresh Tokens | Stored tokens are hashed and unique | No plaintext tokens; unique constraint enforced | Pending |
| DB-03 | Multi-Tenancy | Every project belongs to a valid organization | 0 orphan projects | Pending |
| DB-04 | Tasks & Subtasks | Composite foreign key prevents cross-project links | 0 mismatched `project_id` between task and subtask | Pending |
| DB-05 | Task Dependencies | No self-dependency or circular chain | 0 rows where `task_id = depends_on_task_id` | Pending |
| DB-06 | Transactional Outbox | Outbox events are processed without getting stuck | 0 events stuck in pending/processing past SLA | Pending |
| DB-07 | Forge AI (RAG) | Revoked project consent removes vector embeddings | 0 embeddings left for projects with consent disabled | Pending |

## 2. Sample SQL Validation Patterns

```sql
-- 1. Check for duplicate emails (replace table/column names if mapped differently in Prisma)
SELECT LOWER(email) AS normalized_email, COUNT(*)
FROM "User"
GROUP BY LOWER(email)
HAVING COUNT(*) > 1;

-- 2. Check for orphan tasks without a valid project
SELECT t.id, t.title
FROM "Task" t
LEFT JOIN "Project" p ON t."projectId" = p.id
WHERE p.id IS NULL;

-- 3. Check for self-referencing task dependencies
SELECT *
FROM "TaskDependency"
WHERE "taskId" = "dependsOnTaskId";

-- 4. Verify stale outbox events (adjust status/timestamp column names per schema)
SELECT id, "eventType", status, "createdAt"
FROM "OutboxEvent"
WHERE status = 'PENDING'
  AND "createdAt" < NOW() - INTERVAL '15 minutes'
ORDER BY "createdAt" ASC;
