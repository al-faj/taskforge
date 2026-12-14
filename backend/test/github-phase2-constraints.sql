BEGIN;

CREATE FUNCTION pg_temp.expect_rejection(
    statement text,
    expected_state text,
    test_name text
) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    actual_state text;
BEGIN
    BEGIN
        EXECUTE statement;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            actual_state = RETURNED_SQLSTATE;

        IF actual_state <> expected_state THEN
            RAISE EXCEPTION
                'FAIL: % - expected %, received %',
                test_name, expected_state, actual_state;
        END IF;

        RAISE NOTICE 'PASS: %', test_name;
        RETURN;
    END;

    RAISE EXCEPTION
        'FAIL: % - invalid operation accepted', test_name;
END;
$$;

INSERT INTO "User"
(id, name, email, "passwordHash", "updatedAt")
VALUES
('qa-a', 'Admin A', 'qa-a@example.invalid', 'synthetic', now()),
('qa-b', 'Admin B', 'qa-b@example.invalid', 'synthetic', now()),
('qa-actor', 'Actor', 'qa-actor@example.invalid', 'synthetic', now());

INSERT INTO "Organization"
(id, name, slug, "updatedAt")
VALUES
('qa-org-a', 'QA A', 'github-qa-a', now()),
('qa-org-b', 'QA B', 'github-qa-b', now());

INSERT INTO "OrganizationMember"
(id, "userId", "organizationId", role)
VALUES
('qa-ma', 'qa-a', 'qa-org-a', 'ADMIN'),
('qa-mb', 'qa-b', 'qa-org-b', 'ADMIN'),
('qa-mc', 'qa-actor', 'qa-org-a', 'MANAGER');

INSERT INTO "Project"
(id, "organizationId", name, "createdById", "updatedAt")
VALUES
('qa-project-a', 'qa-org-a', 'Project A', 'qa-a', now()),
('qa-project-b', 'qa-org-b', 'Project B', 'qa-b', now());

INSERT INTO "GitHubInstallation"
(
 id, "organizationId", "githubInstallationId",
 "githubAppId", "githubAccountId", "accountLogin",
 "accountType", "repositorySelection", permissions,
 "connectedByUserId", "lastVerifiedAt", "updatedAt"
)
VALUES
(
 'qa-installation-a', 'qa-org-a', '1001',
 '2001', '3001', 'qa-account',
 'USER', 'SELECTED',
 '{"contents":"read","members":"read","metadata":"read","pull_requests":"read"}',
 'qa-a', now(), now()
);

INSERT INTO "GitHubRepository"
(
 id, "organizationId", "installationId",
 "githubRepositoryId", "ownerLogin", name,
 "isPrivate", "updatedAt"
)
VALUES
(
 'qa-repository-a', 'qa-org-a', 'qa-installation-a',
 '4001', 'qa-account', 'private-repo', true, now()
);

INSERT INTO "GitHubProjectRepository"
(
 "organizationId", "projectId",
 "repositoryId", "connectedByUserId"
)
VALUES
(
 'qa-org-a', 'qa-project-a',
 'qa-repository-a', 'qa-actor'
);

-- 1. Cross-tenant repository association.
SELECT pg_temp.expect_rejection(
    $q$INSERT INTO "GitHubProjectRepository"
    ("organizationId","projectId","repositoryId","connectedByUserId")
    VALUES ('qa-org-b','qa-project-b','qa-repository-a','qa-b')$q$,
    '23503',
    'Cross-tenant repository mapping rejected'
);

-- 2. Cross-tenant project association.
SELECT pg_temp.expect_rejection(
    $q$INSERT INTO "GitHubProjectRepository"
    ("organizationId","projectId","repositoryId","connectedByUserId")
    VALUES ('qa-org-a','qa-project-b','qa-repository-a','qa-a')$q$,
    '23503',
    'Cross-tenant project mapping rejected'
);

-- 3. Cross-tenant actor attribution.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubInstallation"
    SET "connectedByUserId" = 'qa-b'
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'Cross-tenant installation actor rejected'
);

-- 4. Repository mapping actor attribution.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubProjectRepository"
    SET "connectedByUserId" = 'qa-b'
    WHERE "repositoryId" = 'qa-repository-a'$q$,
    '23514',
    'Cross-tenant mapping actor rejected'
);

-- 5. Installation ownership immutability.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubInstallation"
    SET "organizationId" = 'qa-org-b',
        "connectedByUserId" = 'qa-b'
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'Installation ownership transfer rejected'
);

-- 6. Repository ownership immutability.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubRepository"
    SET "organizationId" = 'qa-org-b'
    WHERE id = 'qa-repository-a'$q$,
    '23514',
    'Repository ownership transfer rejected'
);

-- 7. Permanent installation claim.
SELECT pg_temp.expect_rejection(
    $q$DELETE FROM "GitHubInstallation"
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'Installation claim deletion rejected'
);

-- 8. Permanent repository claim.
SELECT pg_temp.expect_rejection(
    $q$DELETE FROM "GitHubRepository"
    WHERE id = 'qa-repository-a'$q$,
    '23514',
    'Repository claim deletion rejected'
);

-- 9. Write permission escalation.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubInstallation"
    SET permissions = jsonb_set(
        permissions, '{contents}', '"write"'
    )
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'GitHub write permission escalation rejected'
);

-- 10. Invalid installation lifecycle.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubInstallation"
    SET status = 'DISCONNECTED'
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'Invalid installation lifecycle rejected'
);

-- 11. Invalid repository lifecycle.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubRepository"
    SET status = 'REMOVED'
    WHERE id = 'qa-repository-a'$q$,
    '23514',
    'Invalid repository lifecycle rejected'
);

-- 12. Duplicate global repository claim.
SELECT pg_temp.expect_rejection(
    $q$INSERT INTO "GitHubRepository"
    (
      id,"organizationId","installationId",
      "githubRepositoryId","ownerLogin",name,
      "isPrivate","updatedAt"
    )
    VALUES
    (
      'qa-duplicate','qa-org-a','qa-installation-a',
      '4001','qa-account','duplicate',true,now()
    )$q$,
    '23505',
    'Duplicate repository claim rejected'
);

-- 13. Duplicate global installation claim.
SELECT pg_temp.expect_rejection(
    $q$INSERT INTO "GitHubInstallation"
    (
      id,"organizationId","githubInstallationId",
      "githubAppId","githubAccountId","accountLogin",
      "accountType","repositorySelection",permissions,
      "connectedByUserId","lastVerifiedAt","updatedAt"
    )
    SELECT
      'qa-installation-duplicate','qa-org-b',
      "githubInstallationId","githubAppId",
      "githubAccountId","accountLogin",
      "accountType","repositorySelection",permissions,
      'qa-b',now(),now()
    FROM "GitHubInstallation"
    WHERE id = 'qa-installation-a'$q$,
    '23505',
    'Duplicate installation claim rejected'
);

-- 14. Existing member removal compatibility.
DELETE FROM "OrganizationMember"
WHERE id = 'qa-mc';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "OrganizationMember"
        WHERE id = 'qa-mc'
    ) THEN
        RAISE EXCEPTION 'FAIL: Member removal';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "GitHubProjectRepository"
        WHERE "connectedByUserId" = 'qa-actor'
    ) THEN
        RAISE EXCEPTION 'FAIL: Historical attribution lost';
    END IF;

    RAISE NOTICE
        'PASS: Member removal preserves historical attribution';
END;
$$;

-- 15. Removed member cannot create fresh attribution.
SELECT pg_temp.expect_rejection(
    $q$UPDATE "GitHubInstallation"
    SET "connectedByUserId" = 'qa-actor'
    WHERE id = 'qa-installation-a'$q$,
    '23514',
    'Removed member attribution rejected'
);

ROLLBACK;
