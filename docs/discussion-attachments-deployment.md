# Discussion attachment deployment

The release profile keeps discussion attachments disabled. The HTTP runtime
and GraphQL attachment selection both require development mode. Leave the
frontend attachment flag off until both server entry points have passed the
production acceptance checks.

## Provisioning

- Use a dedicated private S3-compatible bucket with TLS and encryption at
  rest. For Amazon S3, enable all four Block Public Access settings and
  enforce bucket owner ownership. For another provider, verify equivalent
  protection and test an unsigned object request. The application only needs
  object read, conditional write, and deletion under
  `discussion-attachments/`. Keep bucket administration and provisioning
  permissions separate from runtime credentials. Verify that the provider
  enforces `If-None-Match: *` and the supplied SHA-256 checksum.
- Run ClamAV with an up-to-date signature database. Give the API access to
  an absolute Unix socket through a dedicated mount or host group. Restrict
  access to that socket and disable clamd's unauthenticated TCP listener.
  Keep scanner configuration and signatures separate from executable uploads.
  Set the stream limit to accommodate the application's 10 MiB maximum and
  review daemon scan limits, memory, and concurrency for that workload.
- Use authenticated Redis over TLS and a policy that does not evict the
  admission keys. Redis admission fails closed when a command fails or
  times out. Released reservations use unique IDs and abandoned reservations
  expire after five minutes. Asynchronous Redis replication can still lose
  acknowledged leases or rate history during failover. Do not assume a hard
  cross-replica admission ceiling after a failover. Verify the target provider's
  persistence and failover behavior before enabling the feature, and stop
  attachment traffic when admission state cannot be trusted. PostgreSQL
  independently enforces durable storage quotas and attachment authorization.
- Size the proxy and API for at most 10 MiB per accepted upload and the existing
  30-second body deadline. The scanner has a 20-second application deadline
  and the S3 adapter uses a 15-second deadline per operation with one attempt.
  Keep the PostgreSQL statement and connection limits compatible with the
  admission lease. Monitor scanner failures, cleanup failures, pending rows,
  storage use, and Redis errors without logging filenames or file bytes.

The Compose API image does not bundle ClamAV. Provide a private socket mount
for each API replica before introducing a production enablement change. A
combined Render process requires an approved way to reach an isolated local
Unix socket. The base Render profile does not provision one.

## Acceptance and rollback

Run the Redis and PostgreSQL integration script against a fresh migrated
loopback database named `taskforge_attachment_qa_<hex>` and an empty Redis
logical database 14. Supply `ATTACHMENT_QA_DATABASE_URL` and
`ATTACHMENT_QA_REDIS_URL` privately. From `backend/`, after building:

```sh
node scripts/test-discussion-attachment-integration.mjs
node scripts/test-discussion-attachment-providers.mjs
```

The provider script expects a loopback S3 endpoint, a private bucket named
`taskforge-attachment-qa-<hex>`, private credentials, and an isolated clamd
Unix socket. Set the `ATTACHMENT_QA_S3_ENDPOINT`, `ATTACHMENT_QA_S3_BUCKET`,
`ATTACHMENT_QA_S3_KEY`, `ATTACHMENT_QA_S3_SECRET`, and
`ATTACHMENT_QA_CLAMD_SOCKET` variables privately. In that test scanner only,
add an HDB signature whose MD5 and byte count match the exact UTF-8 string
`TaskForge harmless scanner integration signature` with no newline in the
fixture bytes. The checks cover scanner verdicts, storage integrity,
conditional writes, unsigned access, and cleanup. They deliberately leave an
isolated bucket's failed fixture available for diagnosis.

Before enabling an approved deployment, verify those checks against its
configured provider, run the real API's upload and download flow with synthetic
users in separate organizations, and rehearse admission state loss and scanner
outages. For rollback, disable the frontend and API upload paths while
preserving metadata and objects. Maintain an authorized cleanup process for
pending objects and review quota usage before re-enabling access.

On 16 December 2026, isolated Redis and PostgreSQL checks passed for shared
admission, lease ownership and expiry, rate enforcement, quota races, access
denial and concurrent cleanup. Local SeaweedFS and ClamAV checks passed for
write/read, integrity failures, conditional writes, unsigned access denial,
deletion, and clean, infected and unavailable scan verdicts. The ClamAV test
used a harmless local signature and the target deployment remains gated.

[Amazon S3 Block Public Access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html) ·
[ClamAV socket protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html) ·
[Redis replication and failover](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/)
