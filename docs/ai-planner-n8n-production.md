# Production n8n AI planner

This runbook enables the existing AI planner through a private, self-hosted n8n
workflow. It preserves the application quotas, tenant checks, immutable draft
versions, signed job-bound envelopes, replay ledger, Redis rate limit, worker
timeouts, and fail-closed job lifecycle. The production gate is off by default.

## Process and network boundary

Run six independently addressable roles: public API, background worker, private
AI verifier, n8n, an external task-runner sidecar, and n8n's dedicated
PostgreSQL service. The API never mounts `/internal/ai-planning/verify`. Only
the `verifier.js` process mounts that route, and its port must not be published
or routed by the public ingress. n8n and the verifier share an internal-only
network. The worker reaches n8n on a second private network over TLS. The task
runner and n8n PostgreSQL service each use a separate internal-only network;
neither can reach the application data network or the internet.

[`deploy/n8n/compose.production.yml`](../deploy/n8n/compose.production.yml) is a
deployment reference, not a turn-key secret store. It publishes no n8n,
runner, database, or verifier port, pins n8n to `10.44.0.10`, gives the
verifier no egress network,
and keeps verifier credentials out of the API/worker environment. The verifier binds only to its dedicated network address (10.45.0.10). The reference requires N8N_TLS_CA_PATH to mount the trusted CA on the worker. The worker uses API heartbeat monitoring rather than the inherited API HTTP healthcheck; the verifier socket healthcheck is liveness only. Use immutable
image digests and adapt the application PostgreSQL/Redis network to the
platform. Pin the official n8n and runner images to the same n8n version, use
the runner's distroless variant, and keep the runner non-root, read-only,
capability-free, and limited to its broker network and `/tmp` tmpfs.

The worker resolves the configured n8n DNS name before every call. Every answer
must fall within `AI_N8N_WEBHOOK_IP_ALLOWLIST`; the selected address is then
pinned into the TLS connection while the original hostname remains the TLS SNI
and certificate-validation name. Redirects, URL credentials, query strings,
fragments, literal-IP URLs, unexpected paths, and non-HTTPS production URLs are
rejected.

## Secret and credential setup

Generate five independent values in the deployment secret manager, in addition
to the dedicated n8n database credentials and Gemini key:

- `AI_N8N_HMAC_SECRET`: worker and verifier only.
- `AI_N8N_WEBHOOK_AUTH_SECRET`: worker and the n8n webhook Header Auth
  credential only.
- `AI_N8N_INTERNAL_VERIFY_SECRET`: verifier and the n8n verifier Header Auth
  credential only.
- `N8N_ENCRYPTION_KEY`: n8n only; back it up separately from the n8n database.
- `N8N_RUNNERS_AUTH_TOKEN`: n8n and its external runner only.

Do not reuse JWT, database, Redis, webhook, verifier, Gemini, or n8n encryption
secrets. The API needs none of the three n8n transport secrets. The verifier
needs neither the API JWT secret nor the webhook/Gemini credentials.

Import
[`n8n/workflows/taskforge-ai-planner.v1.json`](../n8n/workflows/taskforge-ai-planner.v1.json).
The versioned workflow is deliberately inactive and contains no credential IDs
or values. Before activation, create and assign exactly these n8n credentials:

1. On **TaskForge Webhook**, Header Auth with header
   `x-taskforge-webhook-auth` and the webhook-auth secret.
2. On **Verify Dispatch**, Header Auth with header `Authorization` and value
   `Bearer <AI_N8N_INTERNAL_VERIFY_SECRET>`.
3. On **Generate Plan**, Header Auth with header `x-goog-api-key` and the Gemini
   API key.

Set the credential domain restrictions exactly as follows: **TaskForge
Webhook Auth** to `None`, **TaskForge Verifier Auth** to `Specific Domains`
with `ai-verifier`, and **Gemini API Auth** to `Specific Domains` with
`generativelanguage.googleapis.com`. n8n matches URL hostnames without ports;
do not enter schemes, ports, paths, display labels, or wildcards.

Restrict editor access, disable community nodes, keep execution payload saving
off, and do not expose the n8n editor through the application ingress. The
Compose reference sets the no-save policy, immediately soft-deletes completed
execution data, and uses a zero-hour hard-delete buffer with a one-minute purge
interval so transient in-flight payloads are not retained. The
workflow has no retry on the provider call. Do not add workflow retries: an
ambiguous provider outcome is deliberately charged and failed rather than sent
twice.

## Required production configuration

Set these values on the API and worker where applicable:

```text
AI_PLANNER_PROVIDER=n8n
AI_N8N_PRODUCTION_ENABLED=true
AI_N8N_GENERAL_PLANNING=false
AI_PLANNER_GLOBAL_DAILY_LIMIT=100
```

Set these only on the worker:

```text
AI_N8N_WEBHOOK_URL=https://n8n.internal:5678/webhook/taskforge-ai
AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST=https://n8n.internal:5678
AI_N8N_WEBHOOK_IP_ALLOWLIST=10.44.0.10/32
AI_N8N_HMAC_SECRET=<secret>
AI_N8N_WEBHOOK_AUTH_SECRET=<secret>
```

Set these only on the verifier:

```text
AI_N8N_HMAC_SECRET=<same signing secret as worker>
AI_N8N_INTERNAL_VERIFY_SECRET=<independent secret>
AI_N8N_VERIFIER_BIND_HOST=10.45.0.10
AI_N8N_VERIFIER_PORT=3001
```

The production TLS certificate must contain `n8n.internal` (or the selected
private DNS name) as a SAN and chain to a CA trusted by the worker container.
Change the URL, exact origin, certificate SAN, network alias, and IP allowlist
together. Prefer a `/32` or `/128`; use a CIDR only when the platform cannot
provide a stable private address.

## Release verification

1. Keep AI disabled on the API and worker during initial setup. The Compose reference defaults to disabled and keeps n8n and verifier in the explicit ai profile. Start n8n separately to configure the inactive workflow; start the verifier only in the isolated release-test environment with the gate explicitly enabled. Do not enable production traffic yet.
2. Confirm the public API returns 404 for `/internal/ai-planning/verify` and the
   verifier is unreachable from public/edge networks.
3. From the worker network, verify the n8n certificate/SAN and resolved address;
   from n8n, verify the private verifier route is reachable. Confirm neither
   service has a published host port.
4. Import the workflow, assign credentials manually, review the diff, and
   activate the single approved version. Do not run parallel copies.
5. Enable `AI_N8N_PRODUCTION_ENABLED=true` on API, worker, and verifier, restart
   them, and confirm readiness/worker heartbeat.
6. With general planning false on every role, submit the exact synthetic demonstration requirement from AI_SYNTHETIC_REQUIREMENT. Do not submit real user content. Confirm one provider dispatch ledger
   record, one quota charge, an immutable result version, no visible n8n
   execution, and no physical execution payload after one hard-delete interval.
   After explicit privacy approval, enable general planning consistently on all roles and exercise generate, add, improve, regenerate with fictional data, cancellation,
   expired signature, replay, wrong secret, and tenant-access rejection.
7. Monitor queue depth, verifier 401s, provider timeouts, rate-limit denials,
   quota usage, and failed/unknown jobs without logging request bodies or
   credentials.

Real Gemini credentials are required only for the final provider smoke test. If
they are unavailable, leave the workflow inactive and the production gate off;
the release remains blocked rather than substituting the mock provider.

### 16 December 2026 isolated verification

The latest failed `GENERATE` had a dispatch ledger entry and completed about
five seconds after dispatch. The corresponding n8n log recorded upstream
HTTP 503 (`UNAVAILABLE`). The production-mode QA replay passed consent,
idempotent replay, conflict protection and live `GENERATE`. The subsequent
`ADD` was dispatched once, settled its reservation and returned another
upstream HTTP 503. The lifecycle verifier stopped at that failure. The
retained n8n execution-data count after the failed runs was zero.

The independent refinement check then passed live `IMPROVE` and `REGENERATE`,
followed by a single `ADD` request on a separate seeded draft. The addition
preserved both existing tasks and their dependency. The checks verified
immutable draft versions, user and organization quota settlement, approval
replay, task readback and cross-tenant denial. The worker also verified the
internal n8n TLS hostname, health endpoint and nine UI assets. The verifier,
n8n and the runner each had zero published host ports.

All four actions passed individually in the isolated environment. The full
single-draft lifecycle and a production rollout still require verification.
Keep the existing retry policy and production gate.

## Rollback

First set `AI_N8N_PRODUCTION_ENABLED=false` (or
`AI_PLANNER_PROVIDER=disabled`) on API and worker and restart them. This prevents
new reservations and provider calls. Let an already-running provider request
reach its bounded terminal state; do not manually replay it.

Deactivate the n8n workflow, then restore the previous compatible application
artifacts. Keep the dispatch ledger, AI usage buckets, draft versions, queue,
and n8n database intact for audit and reconciliation. Do not delete jobs, reset
quotas, reuse nonces, roll back migrations, or restore the n8n database without
also reconciling possible provider side effects. Re-enable only after the
worker, verifier, TLS allowlists, workflow version, and credentials have been
revalidated.

### Final quota-compliant lifecycle verification

On December 16, 2026, the corrected isolated production-mode
lifecycle verifier passed all checks:

- Mandatory privacy acknowledgement.
- Request replay and conflict protection.
- Live GENERATE, ADD and IMPROVE on the same draft.
- Immutable draft versions 2, 3 and 4.
- User and organization quota settlement.
- Fourth request rejection without an additional reservation.
- Unchanged draft version after quota rejection.
- Approval replay and task creation/readback.
- Cross-tenant access denial.

REGENERATE passed independent live provider verification.

The verifier respects the existing three-request user daily
limit. No application quota or security policy was weakened.

Remote production deployment remains pending.
