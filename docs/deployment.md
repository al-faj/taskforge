# Secure Deployment Guide

Start with the [hosting plan, exact input list and release checklist](release.md).
The existing Render Free service has its own [deployment guide](render-free.md).
Use the production manifest below for a release. The root Compose file and
guarded staging stack are for local development and verification.

## Architecture

Deploy the static frontend behind an HTTPS-capable web server or CDN. Route API,
GraphQL, SSE, health, and protected metrics traffic to the Nest API. Run the
worker either separately or through the optional combined supervisor.
Both processes require PostgreSQL and Redis connectivity.

The n8n AI planner is disabled in production unless its explicit gate and all
endpoint protections validate. See the
[production n8n AI planner runbook](./ai-planner-n8n-production.md). The older
[local synthetic demonstration](./ai-planner-n8n-local.md) remains available
for loopback-only tests.
Email delivery supports either SMTP (including local Mailpit) or Brevo's HTTPS
transactional email API.

PostgreSQL is authoritative. Redis carries BullMQ jobs, cache state, and worker
heartbeats. Losing Redis can delay work, but business records and the
transactional outbox remain in PostgreSQL for recovery.

## Production Compose profile

The [production manifest](../deploy/production/compose.yaml) runs one API, one
BullMQ worker and one static frontend on a single private Docker host. It assumes
a host TLS proxy, separately provisioned PostgreSQL and Redis, and Brevo for
transactional mail. The data services can run privately on the same VPS or
on managed infrastructure.
It publishes only loopback upstreams. Provision the proxy, certificates, data
services, backups, secret store and image registry separately. This profile
does not establish high availability or perform migrations on startup.

### Release inputs

- Record the reviewed source revision, lockfiles, migration list, image digests,
  previous compatible release and secret version references. Include untracked
  source and migrations in review before building from a clean checkout.
- Build the backend once from `backend/Dockerfile` with context `backend`. Use
  the same runtime digest for API and worker. Build `frontend/Dockerfile` with
  context `frontend` and the public build argument
  `VITE_GRAPHQL_URL=https://api.example.com/graphql`, substituting the actual
  origin. Never put secrets in Vite variables. Check the resulting bundle
  against the intended host. Changing a runtime variable cannot retarget it.
- Supply the [production input template](../deploy/production/.env.example)
  through the secret manager. Image names exclude tags and digests. Each
  digest is the 64 hexadecimal characters after `sha256:` in the registry
  manifest reference. Keep filled files outside the checkout with mode 0600.
  Shell variables override Compose env files. Use a clean deployment environment.
  Never log resolved Compose output, process environments or container inspection data.
- Use PostgreSQL 18 with **pgvector** installed. The embeddings migration
  requires the `vector` extension even when AI is disabled. Arrange for the DBA
  to enable it or grant the migration role permission to create it. Use
  authenticated, certificate-validated TLS for both database URLs. Use a
  least-privilege application role in both runtime URLs. Inject the separate
  direct DDL connection only into the migration job.
- Use a dedicated, authenticated, persistent Redis instance with TLS, AOF,
  `appendfsync everysec`, `noeviction` and capacity alerts. Confirm the Redis
  ACL supports BullMQ and the cache. Never share queues between environments.
- Set independent high-entropy signing and metrics secrets. Set `FRONTEND_URL`
  to the exact HTTPS web origin without a trailing slash. Compose reuses it for
  CORS. Supply the trusted proxy peer as seen by the container, restrict
  upstream access to that proxy and overwrite incoming forwarding headers.
- Route the web origin to `127.0.0.1:8080` and the API origin to
  `127.0.0.1:3000`. Forward authorization and preflight requests. Disable
  proxy buffering for `/notifications/stream` and allow long-lived connections.
  Keep health and metrics endpoints private. Exclude query strings, tokens,
  cookies and request bodies from logs.

### Provider gates

The profile requires Brevo on **both** processes. Confirm the sender identity
and account status, then check provider acceptance and receipt for an approved
test mailbox in a separate test environment before enabling real traffic.
The application's SMTP alternative requires changing the profile for both
processes to supply the SMTP settings below and removing the Brevo requirements.
Keep GitHub App/OAuth/webhooks, n8n planning, Gemini processing and workflow
automation disabled until separately configured and verified. The discussion
attachment path for S3 and malware scanning is development-only. Leave it off
in production. Never use synthetic credentials as a live verification result.

### Preflight and cutover

Run from the repository root with deployment inputs injected. The first command
validates Compose without printing interpolated secrets.

```bash
docker compose -f deploy/production/compose.yaml config --quiet
```

Follow the build and release sequence below. Use a separate release job with
the matching backend source, pnpm dependencies and direct database credentials.
The minimal runtime image has no Prisma CLI. Check the database identity before
any migration. A pending migration can produce a nonzero initial status.
Investigate drift, failed migrations or unexpected history before proceeding.
Require a clean status after migration.

```bash
(cd backend && pnpm exec prisma migrate status)
# Only after backup, SQL review and approval for the intended target
(cd backend && pnpm exec prisma migrate deploy)
(cd backend && pnpm exec prisma migrate status)
```

Only during an authorized rollout, with traffic held at the edge, start the
approved images and run the local gate. Use Node.js 22 on the host and provide
`METRICS_ACCESS_TOKEN` through the secret store.

```bash
docker compose -f deploy/production/compose.yaml pull
docker compose -f deploy/production/compose.yaml up -d --no-build --wait --wait-timeout 180
docker compose -f deploy/production/compose.yaml ps
node deploy/production/check-health.mjs
```

The [gate](../deploy/production/check-health.mjs) exits nonzero on a failed
login-page fetch, liveness, dependency readiness, inactive worker, anonymous
metrics access or failed authenticated scrape. A worker endpoint can return
HTTP 200 with an inactive status. Check the JSON value. A shared Redis heartbeat
can outlive an old worker for 150 seconds. Confirm the new worker started and
repeat the gate after that interval. Check queue progress or a controlled job
before shifting traffic. Separately verify public-facing TLS, CORS, streaming,
authentication and tenant permissions through the approved private test route.

## Backend configuration reference

These are application settings across supported deployment models. For
the production Compose profile, use the [mandatory and optional input
list](release.md#exact-configuration-for-this-profile). It fixes the mail
provider, TLS and feature gates and derives CORS from the frontend origin.

Use a deployment secret manager. Do not commit environment files or copy local
staging credentials.

| Variable                                                        | Runtime purpose                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `NODE_ENV=production`, `PORT`                                   | Production validation and API listener                                   |
| `DATABASE_URL`                                                  | Application PostgreSQL connection                                        |
| `DATABASE_URL_UNPOOLED`                                         | Direct PostgreSQL connection used by Prisma migrations                   |
| `JWT_ACCESS_SECRET`                                             | Independent JWT signing secret, at least 32 characters                   |
| `JWT_ACCESS_EXPIRES_IN`                                         | Access-token lifetime; defaults to `15m`                                 |
| `REFRESH_TOKEN_TTL_DAYS`                                        | Refresh-token lifetime; defaults to 7 days                               |
| `METRICS_ACCESS_TOKEN`                                          | Independent non-whitespace bearer token, at least 32 characters          |
| `CORS_ORIGINS`                                                  | Comma-separated exact browser origins, without paths or trailing slashes |
| `FRONTEND_URL`                                                  | Public frontend origin used for invitation links                         |
| `REDIS_HOST`, `REDIS_PORT`                                      | Redis endpoint                                                           |
| `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_TLS`                 | Managed Redis authentication and TLS when required                       |
| `EMAIL_PROVIDER`                                                | Optional `smtp` (default) or `brevo` provider selection                  |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | SMTP/Mailpit delivery when SMTP is selected                              |
| `BREVO_API_KEY`                                                 | Secret Brevo API credential; required only for `EMAIL_PROVIDER=brevo`    |
| `BREVO_SENDER_EMAIL`                                            | Verified Brevo sender address                                            |
| `BREVO_SENDER_NAME`                                             | Sender display name; defaults to `TaskForge`                             |
| `TRUST_PROXY`                                                   | Explicit trusted proxy ranges; omit unless the proxy path is controlled  |
| `VITE_GRAPHQL_URL`                                              | Public GraphQL URL compiled into the frontend artifact                   |
| `AI_PLANNER_PROVIDER`, `AI_N8N_PRODUCTION_ENABLED`              | Fail-closed n8n selection and explicit production enablement gate        |
| `AI_N8N_WEBHOOK_URL`, `AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST`         | Fixed private HTTPS webhook and exact allowed origin                     |
| `AI_N8N_WEBHOOK_IP_ALLOWLIST`                                   | CIDRs permitted after DNS resolution; prefer a single-host prefix        |
| `AI_N8N_VERIFIER_BIND_HOST`, `AI_N8N_VERIFIER_PORT`             | Dedicated verifier listener, private network only                        |

The backend validates required values at startup. Production requires a metrics
token. Never set `TRUST_PROXY=true`; configure only known proxy hops or ranges.

### Render environment for Brevo

Set these values on every backend process that can send email (the API for
invitations and the worker/combined process for reminders):

```text
EMAIL_PROVIDER=brevo
BREVO_API_KEY=<secret value from the Render secret environment>
BREVO_SENDER_EMAIL=<sender address verified in Brevo>
BREVO_SENDER_NAME=TaskForge
```

Do not expect SMTP fallback: a Brevo failure remains a Brevo failure. Keep the
existing SMTP variables only if another environment still selects SMTP. Never
put `BREVO_API_KEY` in a frontend variable, build argument, repository file, or
log.

## Network and TLS

- Terminate TLS at a trusted load balancer or web server and redirect HTTP to
  HTTPS. Encrypt upstream connections when traffic crosses an untrusted network.
- Keep PostgreSQL, Redis, worker, and SMTP management endpoints on private
  networks. Do not publish their ports to the internet.
- Restrict `/metrics` at the network layer as well as with its bearer token.
- Set `CORS_ORIGINS` to the deployed frontend origins. CORS is not an
  authorization boundary; backend authentication and tenant checks remain
  mandatory.
- Configure `TRUST_PROXY` only when the request path and forwarded headers are
  controlled. Rate limiting depends on correct client-address handling.

## Build and release sequence

1. Select an immutable commit and install each application with its committed
   lockfile using pnpm 10.34.5 and Node.js 22.
2. Generate Prisma Client, then run backend/frontend lint, tests, type checking,
   and production builds as described in [testing](testing.md).
3. Build two immutable images. Reuse the backend image for the API and worker
   and supply the final `VITE_GRAPHQL_URL` while building the frontend.
4. Back up PostgreSQL and verify the restore procedure. Test migrations first
   against an isolated, sanitized copy of representative data.
5. Run `pnpm exec prisma migrate status`, review every pending SQL migration,
   and apply it once with `pnpm exec prisma migrate deploy` using
   `DATABASE_URL_UNPOOLED`. Do not run `migrate dev` in a deployment.
6. Start or update the API and worker. Confirm readiness and worker heartbeat
   before shifting traffic or completing the rollout.
7. Run the release checks below and monitor logs, errors, queue depth, and
   pending outbox work.

Prisma migrations have no automatic down-migration workflow here. Prefer a
forward corrective migration. Roll back application artifacts only when the
deployed schema remains compatible. For a data restore, stop writers, follow a
tested database recovery procedure, and account for jobs and email side effects
before resuming service.

## Runtime services

Run at least one API process and one worker process. Give both graceful shutdown
time: the worker handles `SIGINT` and `SIGTERM` and closes its application
context. Configure durable PostgreSQL storage, connection limits, backups, and
retention appropriate to the hosting platform.

Use authenticated Redis and TLS where supported. Redis persistence and high
availability reduce delayed-job loss, but recovery must still reconcile the
PostgreSQL outbox. Configure a verified sender and monitor rejected or uncertain
delivery outcomes; the worker intentionally avoids blind retries when provider
acceptance is ambiguous.

A successful Brevo API response means Brevo accepted the request and returned a
message identifier. It does not prove inbox delivery: later outcomes can include
bounces, blocks, spam filtering, or delay. Reconcile those outcomes in Brevo;
do not reset reminder state merely because the recipient did not see a message.

Brevo idempotency keys are UUIDs placed in the request body's `headers` object.
Brevo currently documents a 30-minute TTL. A `duplicate_parameter` response for
the same key within that window is treated as prior acceptance, so TaskForge
keeps the existing invitation/reminder state instead of creating another send.

HTTP 429 is an explicit retryable rejection and uses the existing bounded
BullMQ attempt policy. Provider `Retry-After` and `x-sib-ratelimit-reset`
headers override that attempt's delay. Credential and other non-retryable 4xx
responses stop automatic retries. Network failures, timeouts, HTTP 408, and 5xx
responses are ambiguous and are never blindly retried.

## Resource-constrained combined deployment

Separate API and worker processes remain supported and are preferred for
independent scaling and failure isolation.

Build the backend and run `pnpm run start:combined` to start both processes
under one supervisor.

An unexpected child exit terminates the remaining child and causes the
supervisor to exit unsuccessfully. Configure automatic instance recovery
through the hosting platform.

The supervisor allows up to 10 seconds for shutdown before forced
termination. Allow at least 15 seconds of container termination grace time.

### Runtime tuning

| Variable                      | Standalone default | Combined default | Range         |
| ----------------------------- | ------------------ | ---------------- | ------------- |
| DATABASE_CONNECTION_LIMIT     | Prisma default     | 1 per process    | 1-10          |
| DATABASE_POOL_TIMEOUT_SECONDS | Prisma default     | 10               | 1-60          |
| WORKER_CONCURRENCY            | 1                  | 1                | 1-4           |
| WORKER_DRAIN_DELAY_SECONDS    | 5                  | 180              | 1-180         |
| OUTBOX_POLL_INTERVAL_MS       | 1000               | 15000            | 1000-60000    |
| REMINDER_SCAN_INTERVAL_MS     | 300000             | 300000           | 60000-3600000 |

Supply these settings through the process environment before startup.
Explicit PostgreSQL URL pool parameters take precedence.
Combined mode is enabled automatically by the supervisor.

Worker heartbeat interval is 60 seconds with a 150-second expiration.
Stalled-job checks run every 60 seconds in combined mode and every
30 seconds in standalone mode.

### Free-tier limitations

- Render Free web services can sleep after 15 minutes without inbound traffic;
  a sleeping combined API/worker cannot process reminders continuously. Render
  Background Workers do not have a Free instance type. Use paid, always-on
  compute for dependable deadlines.
- Reminder recovery windows are bounded; extended downtime can miss reminders.
- Expired reminders are skipped.
- Brevo's current Free plan advertises 300 sends per day. Limits and account
  policy can change; verify the dashboard before release. Exhaustion can delay
  email beyond TaskForge's deadline.
- API rate limits and daily send credits are different controls. Treat HTTP 429
  as a capacity signal and investigate quota before any manual replay.
- Local Redis command estimates are not provider billing guarantees.
- Verify managed Redis compatibility and email transport availability.
- Do not use artificial keep-alive traffic to bypass hosting restrictions.
- Combined mode couples API and worker scaling and failure domains.

See [performance](performance.md) for measured local benchmarks.

## Rollback

1. Hold traffic for failed readiness, missing heartbeat, unexpected error rates,
   broken login or tenant access anomalies. Isolate affected tenants immediately
   if access control is suspect. Record request IDs, digests and migration state.
2. Pause writers and job consumers if schema, queue compatibility or duplicate
   effects are uncertain. Preserve PostgreSQL, Redis and outbox state. Capture a
   recovery point and identify in-flight jobs and provider acknowledgments.
3. If the schema and job payloads remain backward compatible, select the
   previous verified manifest, API/worker digest, frontend digest and compatible
   secret references. Keep current security rotations intact. Repeat the quiet
   validation, pull, startup and health commands above with the same project
   name. Verify the running digests and frontend API origin.
4. If incompatible, keep traffic paused. Use a reviewed forward repair or
   restore a verified backup to a **separate** database under the recovery plan.
   Reconcile post-backup writes, queued jobs, outbox records and sent email
   before switching connections. Never reset the database, delete volumes,
   clear queues or blindly replay messages.
5. Confirm migration compatibility, heartbeat renewal, login, tenant isolation,
   task reads, SSE and queue progress. Restore traffic gradually and monitor
   errors, saturation and outbox age. Escalate if any gate still fails.

## Health and monitoring

| Endpoint         | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `/health/live`   | API process is running                                                  |
| `/health/ready`  | PostgreSQL and Redis are reachable; returns failure when either is down |
| `/health/worker` | Worker heartbeat is active, unknown, or unavailable                     |
| `/metrics`       | Bearer-protected Prometheus text metrics                                |

Use liveness only for process restart decisions and readiness for traffic
routing. Alert on readiness failures, missing worker heartbeat, authentication
and server errors, queue growth, exhausted outbox attempts, pending outbox work,
and uncertain email outcomes. Centralize structured JSON stdout/stderr logs and
retain `x-request-id` for correlation without recording credentials or payloads.

## Release verification

- Confirm CI completed for the selected commit and no migration is pending.
- Verify HTTPS, certificate validity, CORS, security headers, and expected
  trusted-proxy behavior.
- Verify registration/login or an approved existing test account, organization
  selection, protected-route rejection, refresh, logout, and session expiry.
- Exercise project/task changes, dependencies, reviews, notifications, and
  invitation email using nonproduction fixtures.
- Check API readiness, worker heartbeat, Redis queues, outbox recovery, SMTP,
  metrics authentication, and rollback prerequisites.
- Perform responsive light/dark browser checks against the built frontend.

The guarded [local staging guide](../staging/README.md) exercises clean
migrations and core workflows. It does not prove compatibility with existing
production rows or replace backup/restore testing.
