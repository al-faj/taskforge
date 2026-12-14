#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

REDIS="taskforge-github-disposable-test-redis"

if docker container inspect "$REDIS" >/dev/null 2>&1
then
  echo "STOP: Disposable Redis container already exists"
  exit 1
fi

REDIS_IMAGE=$(docker inspect taskforge-prodqa-redis \
  --format '{{.Image}}')

export REDIS_PASSWORD="$(python3 -c \
  'import secrets; print(secrets.token_hex(32))')"

docker run -d --rm \
  --name "$REDIS" \
  --publish 127.0.0.1::6379 \
  --memory 128m \
  --memory-swap 128m \
  --pids-limit 64 \
  --label taskforge.disposable=true \
  --entrypoint redis-server \
  "$REDIS_IMAGE" \
  --save "" \
  --appendonly no \
  --requirepass "$REDIS_PASSWORD" \
  >/dev/null

trap 'docker stop "$REDIS" >/dev/null 2>&1 || true' EXIT

ready=false

for i in $(seq 1 30)
do
  if docker exec \
    -e REDISCLI_AUTH="$REDIS_PASSWORD" \
    "$REDIS" redis-cli ping 2>/dev/null | grep -qx PONG
  then
    ready=true
    break
  fi

  sleep 1
done

test "$ready" = true

export REDIS_PORT=$(docker port "$REDIS" 6379/tcp | \
  sed -n 's/^127\.0\.0\.1:\([0-9]*\)$/\1/p')

test -n "$REDIS_PORT"

export REDIS_HOST="127.0.0.1"
export REDIS_TLS="false"

unset REDIS_USERNAME

export TASKFORGE_GITHUB_QA_RUNTIME="true"

bash scripts/test-github-postgres.sh --runtime

echo "PASS: Disposable Redis and PostgreSQL runtime verification"
