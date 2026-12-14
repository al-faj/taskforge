CREATE FUNCTION rag_cleanup_deleted_task_embeddings()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    DELETE FROM "AiAssistantTaskEmbedding"
    WHERE "taskId" = NEW."id"
      AND "organizationId" = NEW."organizationId"
      AND "projectId" = NEW."projectId";

    RETURN NEW;
END;
$$;

CREATE TRIGGER rag_task_soft_delete_cleanup
AFTER UPDATE OF "deletedAt" ON "Task"
FOR EACH ROW
WHEN (
    NEW."deletedAt" IS NOT NULL
    AND OLD."deletedAt" IS DISTINCT FROM NEW."deletedAt"
)
EXECUTE FUNCTION rag_cleanup_deleted_task_embeddings();

DELETE FROM "AiAssistantTaskEmbedding" e
USING "Task" t
WHERE e."taskId" = t."id"
  AND e."organizationId" = t."organizationId"
  AND e."projectId" = t."projectId"
  AND t."deletedAt" IS NOT NULL;
