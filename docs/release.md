# TaskForge portfolio release

## Hosting decision

For a low-traffic portfolio, start with one always-on Linux x86-64 VPS. Use
the [Hetzner CX23](https://www.hetzner.com/cloud/cost-optimized/) in Germany
or Finland if available. Its 2 shared vCPUs, 4 GB RAM and 40 GB disk are a
starting budget. Build images in CI. The application container limits total
2 GiB. Budget the remainder for the OS, proxy, database, cache and backup
processes. Monitor memory, disk, connections and queue age. Use the CX33
(8 GB) if the smaller size is unavailable or headroom is insufficient.

This is a compatibility assessment. No live host, capacity guarantee or
high availability is implied. One host failure interrupts all services.
[Render Free](https://render.com/docs/free) can sleep while TaskForge needs
continuous reminder, outbox and queue processing.

| Component | How to run it |
| --- | --- |
| Host | Install [Docker Engine and Compose](https://docs.hetzner.com/cloud/apps/list/docker-ce/) and a host TLS reverse proxy. Use a maintained OS and Docker release. Limit SSH to administrative access. |
| Web | Serve the React build from the bundled Nginx at `127.0.0.1:8080`. Point the web DNS name at the proxy. Build with the final absolute HTTPS GraphQL URL. |
| API | Route the API DNS name to NestJS on `127.0.0.1:3000`. Forward `/graphql`, `/account/avatar`, its subpaths and `/notifications/stream`. Preserve Authorization, OPTIONS and streaming responses. [Caddy flushes SSE immediately](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy). Keep other routes private. |
| Worker | Run `node dist/worker.js` continuously from the same digest as the API. No public port. Confirm Redis heartbeat renewal and actual job progress. |
| PostgreSQL | Install PostgreSQL 18 with [pgvector for PG18](https://github.com/pgvector/pgvector#installation). Enable `vector` before the embedding migration. Use persistent storage, TLS and separate runtime and migration roles. |
| Redis | Run dedicated Redis 7 with authenticated [TLS](https://redis.io/docs/latest/operate/oss_and_stack/management/security/encryption/), a persistent data directory, AOF every second, memory headroom and [noeviction for BullMQ](https://docs.bullmq.io/guide/going-to-production). |

The [application manifest](../deploy/production/compose.yaml) starts **only**
the web server, API and worker. Provision PostgreSQL and Redis separately on
the same host for this budget, or use managed services at additional cost.
Use private addresses reachable from the containers, with DNS names matching
trusted TLS certificates. Container loopback points to that container. Restrict
data ports to the application network and the authorized migration runner.
Do not publish them to the internet or disable certificate checks. Use a
controlled proxy hop and strip incoming forwarding headers at the edge.

## Accounts and monthly estimate

Planning snapshot for 15 December 2026. Prices exclude taxes, domain renewal,
additional traffic, paid CI minutes and storage beyond free allowances.
Check region availability and checkout prices before purchase.

| Account or service | Monthly estimate |
| --- | --- |
| Hetzner Cloud, CX23 | [€5.49](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) plus [€0.50 IPv4](https://docs.hetzner.com/general/infrastructure-and-availability/ipv4-pricing/) and [20% server backups](https://docs.hetzner.com/cloud/billing/faq/) ≈ **€7.09**. CX33 with the same extras ≈ **€10.69**. |
| GitHub, Actions and GHCR | €0 within included CI usage. [Container registry storage and bandwidth](https://docs.github.com/en/billing/concepts/product-billing/github-packages) are currently free. |
| DNS and TLS | Use an existing domain with DNS control for web, API and mail verification. Allow for registration if needed. Use automated certificate renewal. |
| Brevo | [Free tier](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) up to 300 sends daily. Verify the sender and authenticate the domain. Monitor quota. |
| Independent backup destination | Use existing secure storage or [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing) within the first 10 GB free. Keep encryption keys separate. |

## Exact configuration for this profile

Use the [blank template](../deploy/production/.env.example) as a checklist.
Inject runtime values from a secret store outside the checkout. Keep registry
credentials, backup keys, DNS credentials and DDL access out of the app.

| Scope | Variables |
| --- | --- |
| Required frontend build input | `VITE_GRAPHQL_URL` such as `https://api.example.com/graphql`. This is public and compiled into the image. |
| Required image references | `BACKEND_IMAGE`, `BACKEND_DIGEST`, `FRONTEND_IMAGE`, `FRONTEND_DIGEST`. Use registry repository paths without tags and 64-character SHA-256 manifest hashes without prefixes. |
| Required web settings | `FRONTEND_URL` with the exact HTTPS web origin, `TRUST_PROXY` with the verified peer IP or restricted CIDR as observed by NestJS. |
| Required secrets and connections | `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `JWT_ACCESS_SECRET`, `METRICS_ACCESS_TOKEN`, `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`. Generate independent signing and metrics values of at least 32 random bytes each. |
| Required transactional mail | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` for both API and worker. |
| Defaults | `JWT_ACCESS_EXPIRES_IN=15m`, `REFRESH_TOKEN_TTL_DAYS=7`, `REDIS_USERNAME=default`, `BREVO_SENDER_NAME=TaskForge`. |
| Set by Compose | `NODE_ENV=production`, `PORT=3000`, `CORS_ORIGINS` from `FRONTEND_URL`, `REDIS_TLS=true`, `EMAIL_PROVIDER=brevo`. |
| Migration job only | Inject `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED` for the intended DB in a separate job with DDL permission. Use a restricted runtime role in both app URLs. |

### Optional integrations

These require deliberate configuration changes. The production manifest
does not forward arbitrary environment variables. Keep browser gates false
until the corresponding backend is verified.

- **SMTP alternative** replaces Brevo on both processes with `EMAIL_PROVIDER=smtp`,
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- **GitHub App** uses `GITHUB_INTEGRATION_ENABLED`, `VITE_GITHUB_INTEGRATION_ENABLED`,
  `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`,
  `GITHUB_APP_PRIVATE_KEY_BASE64`, `GITHUB_CONNECTION_SECRET`, `GITHUB_WEBHOOK_SECRET`,
  `GITHUB_OAUTH_CALLBACK_URL`. Webhook processing adds `GITHUB_WEBHOOK_ENABLED`,
  `GITHUB_WEBHOOK_ACTIVE_KEY_ID`, `GITHUB_WEBHOOK_ENCRYPTION_KEYS` and a proxy route
  for `/github/webhook`.
- **Gemini assistant** uses `AI_ASSISTANT_ENABLED`, `VITE_AI_ASSISTANT_ENABLED`,
  `AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED` and `AI_ASSISTANT_GEMINI_API_KEY`.
- **AI planning** uses `VITE_AI_PLANNER_ENABLED`, `AI_PLANNER_PROVIDER=n8n`
  and `AI_N8N_PRODUCTION_ENABLED=true`. Follow the [role-specific n8n
  configuration](ai-planner-n8n-production.md) for the private verifier,
  endpoint allowlists, signing secrets and provider credentials.
- **Automation** uses `WORKFLOW_AUTOMATION_ENABLED` and `VITE_WORKFLOW_AUTOMATION_ENABLED`.
  Leave `DISCUSSION_ATTACHMENTS_ENABLED` off. See the [attachment deployment and acceptance guide](discussion-attachments-deployment.md).

## Release checklist

- [ ] Review the intended source, lockfiles, migrations and deployment files.
  Stage specific paths only. Run `git diff --cached --stat`, `git diff --cached --check`
  and `bash deploy/production/check-index.sh` with Gitleaks v8 before committing.
  Review changes privately. Ignored paths and secret detection cannot catch every
  sensitive value. Never force-add private files.
- [ ] After authorization, use a reviewed revision with green [CI](../.github/workflows/ci.yml).
  In a clean checkout, confirm `git ls-files 'backend/prisma/migrations/*/migration.sql' | wc -l`
  returns **49** for this release. CI runs checks only. Publish the two images
  after approval, record their registry digests and preserve the prior compatible pair.
- [ ] Provision the host, private data services, TLS, secrets, sender and backups.
  Test restore in isolation. Schedule daily encrypted off-host PostgreSQL backups,
  retain multiple generations and monitor failures. Preserve Redis state and
  reconcile pending jobs with PostgreSQL during recovery.
- [ ] Follow the [cutover commands](deployment.md#preflight-and-cutover).
  Confirm the database target, inspect migration status, review pending SQL,
  apply once with `prisma migrate deploy` and require clean status.
- [ ] Hold traffic. Start pinned images, verify the health gate and repeat after
  150 seconds. Confirm a job completes, SSE streams through the proxy, the web
  bundle reaches the right API and an approved test email arrives. Require
  explicit authorization before public traffic.
- [ ] For a failed rollout, hold traffic and follow the [rollback procedure](deployment.md#rollback).
  Use compatible prior digests or a forward fix. If recovery requires restoring
  data, restore separately and reconcile writes, jobs and email before switching.
