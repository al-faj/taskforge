BEGIN;

ALTER TABLE "GitHubInstallation"
DROP CONSTRAINT "GitHubInstallation_permissions_read_only",
ADD CONSTRAINT "GitHubInstallation_permissions_read_only"
CHECK (
    (
        "accountType" = 'USER'
        AND "permissions" IN (
            '{"contents":"read","metadata":"read","pull_requests":"read"}'::jsonb,
            '{"contents":"read","metadata":"read","pull_requests":"read","members":"read"}'::jsonb
        )
    )
    OR
    (
        "accountType" = 'ORGANIZATION'
        AND "permissions" =
            '{"contents":"read","metadata":"read","pull_requests":"read","members":"read"}'::jsonb
    )
);

COMMIT;
