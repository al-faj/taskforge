CREATE FUNCTION rag_cleanup_archived_project()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE "AiAssistantProjectPolicy"
    SET "enabled" = false,
        "revision" = gen_random_uuid()::text,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "projectId" = NEW."id"
      AND "organizationId" = NEW."organizationId";

    DELETE FROM "AiAssistantTaskEmbedding"
    WHERE "projectId" = NEW."id"
      AND "organizationId" = NEW."organizationId";

    RETURN NEW;
END;
$$;

CREATE TRIGGER rag_project_archive_cleanup
AFTER UPDATE OF "status" ON "Project"
FOR EACH ROW
WHEN (
    NEW."status" = 'ARCHIVED'
    AND OLD."status" IS DISTINCT FROM NEW."status"
)
EXECUTE FUNCTION rag_cleanup_archived_project();

UPDATE "AiAssistantProjectPolicy" p
SET "enabled" = false,
    "revision" = gen_random_uuid()::text,
    "updatedAt" = CURRENT_TIMESTAMP
FROM "Project" pr
WHERE p."projectId" = pr."id"
  AND p."organizationId" = pr."organizationId"
  AND pr."status" = 'ARCHIVED'
  AND p."enabled" = true;

DELETE FROM "AiAssistantTaskEmbedding" e
USING "Project" p
WHERE e."projectId" = p."id"
  AND e."organizationId" = p."organizationId"
  AND p."status" = 'ARCHIVED';
