# Local synthetic n8n planner (Phase 4)

Do not deploy this mode to production. Run with explicit NODE_ENV=development or test and isolated local database/Redis. Keep normal production mode disabled. The host webhook is http://127.0.0.1:5679/webhook/taskforge-ai, with container port 5678.

Generate three independent secrets privately: AI_N8N_HMAC_SECRET (backend only), AI_N8N_WEBHOOK_AUTH_SECRET (backend and webhook header credential named x-taskforge-webhook-auth), and AI_N8N_INTERNAL_VERIFY_SECRET (backend and verifier HTTP header credential named Authorization, value Bearer followed by the secret). Never commit or paste secret values. Gemini credential remains in n8n only.

Start the dedicated verifier with `node dist/verifier.js`. Set AI_N8N_VERIFIER_BIND_HOST to loopback or the actual private Docker bridge address and AI_N8N_VERIFIER_PORT to 3001. Configure the verifier node URL to that private listener. Do not publish or tunnel the verifier port. The public API never serves the verifier route. Verify network isolation before enabling the workflow.

Only the fixed fictional GENERATE input is accepted. Envelope fields are timestamp (epoch milliseconds as string), nonce (job UUID without hyphens), signature (HMAC SHA-256 hex), and canonical base64 JSON body. Sign length-prefixed POST, path /webhook/taskforge-ai, timestamp, nonce and SHA-256 of decoded body, separated by pipes. The verifier returns authorized, input, and dispatchBy (epoch milliseconds). The workflow checks that deadline before the Gemini call; no retries.

The PostgreSQL dispatch ledger retains job IDs and times independently of job deletion, enforcing replay, Pacific-day dispatch caps and a conservative 120-second window. Redis is a second fail-closed rolling-minute limiter. This is a local demo only; process suspension and provider-side queue delays are not externally measurable. Do not run parallel manual workflows or use the same Gemini key elsewhere if relying on these caps.

The local real workflow uses 45-second execution timeout, 30-second Gemini HTTP timeout, 45-second provider HTTP timeout, 47-second worker timeout, and 90-second lease. No provider calls are allowed within two minutes of Pacific midnight. Unknown outcomes are charged conservatively. Keep workflow execution saving off and restrict editor access.
