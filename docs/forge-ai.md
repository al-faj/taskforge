# Forge AI — Technical Architecture

Forge AI combines authorized project context,
database-calculated metrics, semantic task retrieval
and Google Gemini generation.

## Technology stack

| Component | Implementation |
| --- | --- |
| Generation model | gemini-3.5-flash-lite |
| Embedding model | gemini-embedding-001 |
| Vector dimensions | 768 |
| Normalization | L2 with float32 rounding |
| Vector storage | PostgreSQL with pgvector |
| Database | Neon Serverless PostgreSQL |
| Backend | NestJS, TypeScript, Prisma |

## Direct project-context analysis

| Evidence source | Maximum records |
| --- | ---: |
| General messages | 20 |
| Task comments | 20 |
| Project announcements | 20 |
| Task snapshots | 19 |
| Project metrics | 1 |

Deleted records are excluded. Context is bounded using
JSON-encoded UTF-8 byte limits. A SHA-256 signature
supports subsequent context revalidation.

## Retrieval-augmented generation

```mermaid
flowchart TD
    A[Task records] --> B[Document chunks]
    B --> C[Gemini embeddings]
    C --> D[(PostgreSQL pgvector)]
    E[User question] --> F[Access and consent checks]
    F --> G[Query embedding]
    G --> H[Tenant-scoped retrieval]
    D --> H
    H --> I[Evidence revalidation]
    I --> J[Evidence and project metrics]
    J --> K[Gemini generation]
    K --> L[Answer and citation validation]
    L --> M[Final permission and evidence checks]
    M --> N[Answer with supporting evidence]
```

The RAG pipeline retrieves up to six task evidence chunks.
Current evidence and metrics are checked before and after
external generation.

## Privacy and authorization

- Administrator-managed project consent.
- Explicit privacy acknowledgment.
- Organization and project access validation.
- Consent revision tracking.
- Transactional embedding deletion upon consent revocation.

External processing may include task records, discussion
content, author names and user questions.

Revocation cannot retract previously transmitted data.

## Transactional quota enforcement

| Scope | Provider budget |
| --- | ---: |
| Global per minute | 120 |
| Global per day | 500 |
| Organization per day | 120 |
| User per organization per day | 60 |

Query embedding reserves one unit. Answer generation
reserves eight units.

Queue reservations use separate accounting buckets,
with a global minute limit of 20 units.

Conditional PostgreSQL upserts enforce concurrent quota
reservations. These are application-defined units,
not provider token counts or billing limits.

## Validation and reliability

- Embedding dimension and numeric-value validation.
- Nonzero vector magnitude and L2 normalization.
- Tenant-scoped evidence retrieval.
- Bounded questions and responses.
- Structured answer and citation validation.
- Permission, consent and evidence revalidation.
- Rejection of stale evidence and changed metrics.

Citation validation constrains references but does not
guarantee factual accuracy or eliminate hallucinations.

## Verification boundaries

Direct project-context analysis and Gemini generation
have been observed in the deployed application.

Vector-based task retrieval is implemented but its
live production operation is not independently verified.

The free-tier environment is subject to provider quotas,
cold starts and background worker interruptions.

## Source references

- [Project context](../backend/src/ai-assistant/forge-project-context.ts)
- [Embedding provider](../backend/src/ai-assistant/ai-assistant-gemini.ts)
- [Vector validation](../backend/src/ai-assistant/ai-assistant-vector.ts)
- [RAG pipeline](../backend/src/ai-assistant/ai-assistant-query.ts)
- [Privacy and quotas](../backend/src/ai-assistant/ai-assistant-policy.ts)
- [Answer validation](../backend/src/ai-assistant/ai-assistant-answer.ts)
- [System architecture](architecture.md)
- [Database architecture](database.md)
