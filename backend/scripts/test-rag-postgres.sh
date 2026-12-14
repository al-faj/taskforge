#!/usr/bin/env bash

set -euo pipefail
set +x
umask 077

cd "$(dirname "${BASH_SOURCE[0]}")/.."

PG=""
REDIS=""

cleanup() {
    if [ -n "$REDIS" ]; then
        docker rm -fv "$REDIS" >/dev/null 2>&1 || true
    fi

    if [ -n "$PG" ]; then
        docker rm -fv "$PG" >/dev/null 2>&1 || true
    fi
}

trap cleanup EXIT

export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
REDIS_PASSWORD="$(openssl rand -hex 24)"

PG=$(docker run -d \
    --name "taskforge-rag-qa-$(openssl rand -hex 6)" \
    --memory 384m \
    --cpus 1 \
    -p 127.0.0.1::5432 \
    -e POSTGRES_USER=rag_qa \
    -e POSTGRES_PASSWORD \
    -e POSTGRES_DB=taskforge_rag_qa \
    taskforge-postgres:phase3-vector)

REDIS=$(docker run -d \
    --name "taskforge-rag-redis-$(openssl rand -hex 6)" \
    --memory 128m \
    --cpus 1 \
    -p 127.0.0.1::6379 \
    taskforge-redis:phase2-hardened \
    redis-server \
    --requirepass "$REDIS_PASSWORD" \
    --save "" \
    --appendonly no \
    --maxmemory 64mb \
    --maxmemory-policy noeviction)

READY=false

for i in $(seq 1 40); do
    if docker exec "$PG" pg_isready \
        -h 127.0.0.1 \
        -U rag_qa \
        -d taskforge_rag_qa >/dev/null 2>&1 &&
        docker exec \
        -e REDISCLI_AUTH="$REDIS_PASSWORD" \
        "$REDIS" redis-cli ping 2>/dev/null |
        grep -qx PONG; then

        READY=true
        break
    fi

    sleep 1
done

test "$READY" = true

PG_PORT=$(docker port "$PG" 5432/tcp | awk -F: '{print $NF}')

REDIS_PORT=$(docker port "$REDIS" 6379/tcp | awk -F: '{print $NF}')

export DATABASE_URL="postgresql://rag_qa:${POSTGRES_PASSWORD}@127.0.0.1:${PG_PORT}/taskforge_rag_qa"

export DATABASE_URL_UNPOOLED="$DATABASE_URL"
export TASKFORGE_RAG_QA_DATABASE_URL="$DATABASE_URL"

export TASKFORGE_RAG_QA_REDIS_PORT="$REDIS_PORT"
export TASKFORGE_RAG_QA_REDIS_PASSWORD="$REDIS_PASSWORD"

# Route reminder integration tests to the disposable Redis instance.
export TEST_REDIS_HOST=127.0.0.1
export TEST_REDIS_PORT="$REDIS_PORT"
export TEST_REDIS_PASSWORD="$REDIS_PASSWORD"
unset TEST_REDIS_USERNAME


unset POSTGRES_PASSWORD REDIS_PASSWORD

pnpm exec prisma migrate deploy > /dev/null

if [ "${1:-}" = "--workflow-runtime" ]; then
    timeout 240s node scripts/test-workflow-runtime.mjs
elif [ "${1:-}" = "--invitation-verification-runtime" ]; then
    timeout 240s node scripts/test-invitation-verification-runtime.mjs
elif [ "${1:-}" = "--phase7-performance-runtime" ]; then
    timeout 240s node scripts/test-phase7-performance-runtime.mjs
elif [ "${1:-}" = "--global-search-runtime" ]; then
    timeout 240s node scripts/test-global-search-runtime.mjs
elif [ "${1:-}" = "--kanban-runtime" ]; then
    timeout 240s node scripts/test-kanban-runtime.mjs
elif [ "${1:-}" = "--email-verification-runtime" ]; then
    timeout 240s node scripts/test-email-verification-runtime.mjs
elif [ "${1:-}" = "--password-recovery-runtime" ]; then
    timeout 240s node scripts/test-password-recovery-runtime.mjs
elif [ "${1:-}" = "--runtime" ]; then
    timeout 240s node scripts/test-rag-runtime.mjs
else
    pnpm exec vitest run \
        src/ai-assistant/ai-assistant.postgres.integration.spec.ts \
        "$@"
fi

echo "PASS: DISPOSABLE RAG DATABASE AND REDIS QA"
