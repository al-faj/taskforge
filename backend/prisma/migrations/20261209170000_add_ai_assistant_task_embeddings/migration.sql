CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE "AiAssistantTaskEmbedding" (
    "taskId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL,
    "embeddingModel" VARCHAR(100) NOT NULL,
    "sourceHash" CHAR(64) NOT NULL,
    "embedding" vector(768) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAssistantTaskEmbedding_pkey"
        PRIMARY KEY ("taskId", "chunkIndex", "embeddingModel"),

    CONSTRAINT "rag_task_embedding_task_fkey"
        FOREIGN KEY ("taskId", "organizationId", "projectId")
        REFERENCES "Task" ("id", "organizationId", "projectId")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "rag_chunk_index_check"
        CHECK ("chunkIndex" >= 0),

    CONSTRAINT "rag_source_hash_check"
        CHECK ("sourceHash" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX "rag_task_embedding_scope_idx"
ON "AiAssistantTaskEmbedding"
("organizationId", "projectId", "embeddingModel");
