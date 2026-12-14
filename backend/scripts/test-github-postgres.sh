#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

DB="taskforge-github-disposable-test-db"

if docker container inspect "$DB" >/dev/null 2>&1; then
  echo "STOP: Disposable test container already exists"
  exit 1
fi

PG_IMAGE="taskforge-postgres:phase3-vector"

export POSTGRES_PASSWORD="$(python3 -c \
  'import secrets; print(secrets.token_hex(32))')"

docker run -d --rm \
  --name "$DB" \
  --publish 127.0.0.1::5432 \
  --memory 512m \
  --memory-swap 512m \
  --pids-limit 128 \
  --label taskforge.disposable=true \
  -e POSTGRES_PASSWORD \
  -e POSTGRES_USER=github_qa \
  -e POSTGRES_DB=taskforge_github_service_qa \
  "$PG_IMAGE" >/dev/null

trap 'docker stop "$DB" >/dev/null 2>&1 || true' EXIT

ready=false

for i in $(seq 1 30); do
  if docker exec "$DB" pg_isready \
    -h 127.0.0.1 \
    -U github_qa \
    -d taskforge_github_service_qa >/dev/null 2>&1
  then
    ready=true
    break
  fi

  sleep 1
done

test "$ready" = true

PORT=$(docker port "$DB" 5432/tcp | \
  sed -n 's/^127\.0\.0\.1:\([0-9]*\)$/\1/p')

test -n "$PORT"

export DATABASE_URL="postgresql://github_qa:${POSTGRES_PASSWORD}@127.0.0.1:${PORT}/taskforge_github_service_qa"
export DATABASE_URL_UNPOOLED="$DATABASE_URL"
export TASKFORGE_GITHUB_QA_DATABASE_URL="$DATABASE_URL"

unset POSTGRES_PASSWORD

pnpm exec prisma migrate deploy

if [ "$#" -eq 0 ]; then
  set -- src/github-integration
fi

if [ "${1:-}" = "--runtime" ]; then
  node scripts/test-github-runtime.mjs
else
  pnpm exec vitest run "$@"
fi

echo "PASS: Disposable PostgreSQL tests completed"
