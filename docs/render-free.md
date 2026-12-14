# TaskForge on Render Free

Reuse the existing `work-bench` web service, Neon database and Upstash Redis.
Use a Render Static Site for the built React frontend and Brevo Free for
transactional email. Use the assigned `onrender.com` origins and existing
verified Brevo sender. This profile is suitable for a low-traffic portfolio demo.
When the free web service sleeps or restarts, its worker stops processing until
the next organic request wakes it. Reminders and email can be delayed or missed.
The static site stays available. Keep all plans free and check billing, quotas,
and any automatic upgrade settings before rollout.
[Render Free limits](https://render.com/docs/free)
· [Neon Free limits](https://neon.com/docs/introduction/plans)
· [Upstash pricing](https://upstash.com/pricing/redis)
· [Brevo Free limits](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan)

## Backend settings

Edit the existing service. Record its current deployed SHA, commands and
configuration privately for rollback. Keep auto-deploy off while promoting this
release so a push and a migration cannot race.

| Render setting | Value |
| --- | --- |
| Service | Existing `work-bench`, Free, native Node |
| Root Directory | `backend` |
| Build Command | `corepack enable && corepack prepare pnpm@10.34.5 --activate && pnpm install --frozen-lockfile --prod=false && pnpm run build` |
| Pre-Deploy Command | Empty |
| Start Command | `pnpm run start:combined` |
| Health Check Path | Keep `/health/ready`. Check `/health/worker` separately after rollout. |
| Public API URL | `https://work-bench.onrender.com` |

The supervisor starts one Nest API and one process hosting the BullMQ workers.
The build generates Prisma Client and compiles Nest. The start command runs
the supervisor. Both commands leave migration execution to the separately
authorized maintenance session. Keep migration credentials out of Render.
Nest binds to Render's `PORT` on the container interface. The platform polls
every few seconds while the service is running. Each readiness check sends a
PostgreSQL query and Redis PING. Upstash lists PING as an exempt operational
command. Keep the dependency checks and use ordinary traffic-driven wakeups.
Render supports SSE over HTTP. Verify the authenticated stream after rollout.
[Render health checks](https://render.com/docs/health-checks)
· [Render SSE support](https://render.com/hosting/apis)
· [Upstash command accounting](https://upstash.com/pricing/redis)

Neon Free lists 100 CU-hours per project, 1 GB of project storage and a
six-hour restore window. The combined worker polls the PostgreSQL outbox while
Render is awake, which can keep Neon compute active. Check actual compute and
storage headroom before the migration and keep an independent backup.
[Neon plan details](https://neon.com/docs/introduction/plans)

### Backend environment

| Variable | Value |
| --- | --- |
| `NODE_VERSION` | `>=22.12.0 <23` |
| `SKIP_INSTALL_DEPS` | `true` |
| `NODE_ENV` | `production` |
| `PORT` | Render's supplied value. Leave unset in the dashboard unless the existing service intentionally overrides it. |
| `DATABASE_URL` | Existing Neon pooled connection string with TLS. Preserve the database, role and provider-supplied SSL options. |
| `DATABASE_URL_UNPOOLED` | Existing Neon direct TLS URL for the same branch and database. Use a least-privilege runtime role here. Inject the direct DDL credential separately for the local migration session. |
| `REDIS_HOST`, `REDIS_PORT` | Upstash Redis TCP hostname and port from its connection panel, usually `6379`. |
| `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_TLS` | Upstash ACL user, usually `default`, TCP credential and `true`. |
| `JWT_ACCESS_SECRET`, `METRICS_ACCESS_TOKEN` | Preserve existing signing secret and independent metrics token. Set a separate random metrics token of at least 32 characters if absent. |
| `FRONTEND_URL`, `CORS_ORIGINS` | Exact HTTPS Static Site origin without trailing slash. If two approved origins need temporary overlap, list them comma-separated in CORS only. |
| `TRUST_PROXY` | Preserve a verified existing value. Leave unset if there is no verified proxy peer or CIDR. Use the platform's documented and verified proxy boundary before configuring proxy-based client attribution. |
| `EMAIL_PROVIDER` | `brevo` |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | Active transactional API key, existing verified sender address, `TaskForge`. |
| `DATABASE_CONNECTION_LIMIT`, `DATABASE_POOL_TIMEOUT_SECONDS` | `1`, `10`. Explicit Prisma URL parameters take priority. |
| `WORKER_CONCURRENCY`, `WORKER_DRAIN_DELAY_SECONDS` | `1` for the main task worker, `180` seconds of idle blocking. The two email workers retain concurrency 2. |
| `OUTBOX_POLL_INTERVAL_MS`, `REMINDER_SCAN_INTERVAL_MS` | `15000`, `300000`. |
| `GITHUB_INTEGRATION_ENABLED`, `GITHUB_WEBHOOK_ENABLED`, `AI_ASSISTANT_ENABLED`, `WORKFLOW_AUTOMATION_ENABLED`, `DISCUSSION_ATTACHMENTS_ENABLED` | `false` |
| `AI_PLANNER_PROVIDER`, `AI_N8N_PRODUCTION_ENABLED` | `disabled`, `false` |

Optional defaults are `JWT_ACCESS_EXPIRES_IN=15m` and
`REFRESH_TOKEN_TTL_DAYS=7`. When switching from SMTP, use Brevo HTTPS on port
443 and retire SMTP settings from the active profile after verification.
Render Free blocks standard outbound SMTP ports. Verify a test email through
one approved real sign-up or invitation after deployment.
[Brevo sender configuration](https://developers.brevo.com/docs/getting-started-with-senders-and-domains)
· [Brevo transactional API](https://developers.brevo.com/docs/send-a-transactional-email)

## Neon migration sequence

1. From the existing branch's SQL editor, verify the intended database, actual
   major version and pgvector availability. The provider supports PostgreSQL 18
   and pgvector. An existing project may use a different major. Preserve that
   version until the release is rehearsed on a copy of its data.

   ```sql
   SHOW server_version;
   SELECT current_database(), current_schema();
   SELECT name, default_version, installed_version
   FROM pg_available_extensions
   WHERE name = 'vector';
   SELECT to_regclass('public._prisma_migrations');
   ```

   If the migration table exists in the configured schema, run this read-only
   query there. Compare applied names and checksums against the release before
   classifying the remaining folders as pending.

   ```sql
   SELECT migration_name, checksum, finished_at, rolled_back_at
   FROM public._prisma_migrations
   ORDER BY started_at;
   ```

   Substitute the configured schema if it differs from `public`.

2. From the reviewed checkout, install backend dependencies. Run status with
   the existing branch's direct TLS URL in `DATABASE_URL_UNPOOLED`, supplied
   privately. For shell commands using libpq, use the Neon direct connection
   settings and a protected password file. Avoid placing a credential-bearing
   URL on the command line.

   ```bash
   cd backend
   pnpm install --frozen-lockfile --prod=false
   pnpm exec prisma migrate status
   ```

3. Confirm the applied history matches this repository and identify pending
   migrations. If the existing database has no Prisma history, reports a
   failure, or has a divergent history, stop and reconcile it before making
   changes. Take an encrypted `pg_dump` backup and confirm a recoverable copy
   on a separate Neon branch within existing free limits, or restore the dump
   locally. Review pending SQL and verify the migration role can create
   `vector`. The checked-in history contains an early drop of the old `Test`
   table and embedding privacy cleanups. Establish whether they are already
   applied. If a pending migration would drop existing data or delete rows,
   stop before applying it and reconcile the release sequence. Keep the
   checked-in migration history intact.
4. With authorization and after the rehearsal, hold live writes during the
   migration window. From the matching release and direct TLS connection, run
   `pnpm exec prisma migrate deploy` once. Run `pnpm exec prisma migrate status`
   again. Expect all 49 migrations applied with zero failures and no pending
   migration. Keep migrations out of Render's build and start commands.
   [Neon PostgreSQL versions](https://neon.com/blog/category/changelog)
   · [Neon pgvector](https://neon.com/docs/extensions/pgvector)

## Upstash free command budget

BullMQ uses the authenticated TLS **TCP** endpoint. Blocking commands are
unavailable on the REST endpoint. Verify the current database is Free, has
eviction disabled, and has command and storage headroom. Leave certificate
validation enabled. Measure the dashboard delta after rollout, with the service
awake during normal demo use. Include queue jobs, API caching, heartbeat,
deploy restarts, and any other clients sharing the database.
[Upstash BullMQ connection](https://upstash.com/docs/redis/integrations/bullmq)
· [Upstash REST limitations](https://upstash.com/docs/redis/features/restapi)

There are three enabled queues. Both email workers now inherit the existing
combined process polling intervals. Upstash Free includes 500,000 commands per
month and 250 MB. Compare local command counts with Upstash dashboard usage.
Requests over the free monthly command limit return errors. Check existing
usage before launch and watch the daily trend after rollout.
[Upstash limit behavior](https://upstash.com/docs/redis/help/faq)

The isolated combined process recorded 92 Redis command-stat calls in 185
awake seconds after completing one test job, with no HTTP probes during the
sample. This includes commands executed inside Lua scripts. A conservative
planning estimate from that sample is about 1,800 calls per awake hour, or
108,000 for 2 awake hours per day over 30 days and 432,000 for 8 hours per day.
Continuous uptime extrapolates to about 1.29 million calls before user traffic.
This is a short local sample, and provider accounting and normal workload can
differ. Use actual Upstash usage to confirm headroom.

## Static Site

| Render setting | Value |
| --- | --- |
| Runtime | Static Site |
| Root Directory | `frontend` |
| Build Command | `corepack enable && corepack prepare pnpm@10.34.5 --activate && pnpm install --frozen-lockfile --prod=false && pnpm run build` |
| Publish Directory | `dist` |
| Start Command | Not applicable |
| Rewrite | Source `/*`, destination `/index.html`, action **Rewrite** |

Set `NODE_VERSION` to `>=22.12.0 <23`, `SKIP_INSTALL_DEPS` to `true`, and
`VITE_GRAPHQL_URL=https://work-bench.onrender.com/graphql`. Set
`VITE_GITHUB_INTEGRATION_ENABLED`, `VITE_AI_PLANNER_ENABLED`,
`VITE_AI_ASSISTANT_ENABLED` and `VITE_WORKFLOW_AUTOMATION_ENABLED` to
`false`. The frontend derives the absolute `/notifications/stream` URL from
the GraphQL origin. Match the actual Static Site origin in backend CORS.
Only public build settings belong in frontend environment variables.

Render serves the bundle without the repository's Nginx settings. In the
static site's Headers settings, add the following for `/*`.
[Render Static Site setup](https://render.com/docs/static-sites)
· [SPA rewrite rules](https://render.com/docs/redirects-rewrites)
· [Custom headers](https://render.com/docs/static-site-headers)

| Header | Value |
| --- | --- |
| `Referrer-Policy` | `no-referrer` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Content-Security-Policy` | `object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |

Use `Cache-Control: no-store` for `/index.html` and the token-bearing entry
routes `/accept-invitation`, `/verify-email`, `/reset-password` and
`/github/callback`. Verify headers on the rewritten routes and ensure assets
are served with the expected content types.

## Release order

1. Review the local follow-up and authorize Git publication and Render deployment.
   Keep auto-deploy off. Configure the Static Site and record its exact URL.
2. Complete the Neon backup, migration rehearsal and authorized migration.
3. Save the backend environment and deploy the approved SHA to `work-bench`
   using **Manual Deploy → Deploy a specific commit**.
   Check `/health/ready` for both dependencies and `/health/worker` for
   `active`. Confirm the release SHA in Render Events and review startup logs.
4. Deploy the frontend at the same SHA. Verify a deep-link refresh, GraphQL
   requests from the approved origin, an authenticated SSE response and a
   controlled verification or invitation email. Measure Upstash and Neon usage.
5. If rollback is needed, first confirm schema compatibility. Use the previous
   compatible Render deploy and frontend build. Preserve the migrated database,
   queues and credentials. If data recovery is required, restore to a separate
   target and reconcile writes and jobs before switching.
