#!/usr/bin/env bash
# Validate the proposed Git snapshot without reading ignored local credentials.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

ignored=$(git ls-files --cached --ignored --exclude-standard)
if [[ -n "$ignored" ]]; then
  echo 'Blocked: ignored files are tracked or staged. Review git ls-files -ci --exclude-standard privately.' >&2
  exit 1
fi

# Short passwords in an otherwise public example may evade entropy-based scans.
if git cat-file -e :deploy/production/.env.example 2>/dev/null; then
  git show :deploy/production/.env.example | awk '
    /^[[:space:]]*(#|$)/ { next }
    /^[A-Z][A-Z0-9_]*=$/ { next }
    /^(JWT_ACCESS_EXPIRES_IN=15m|REFRESH_TOKEN_TTL_DAYS=7|REDIS_USERNAME=default|BREVO_SENDER_NAME=TaskForge)$/ { next }
    { print "Blocked: unexpected production template value at line " NR > "/dev/stderr"; exit 1 }
  '
fi

command -v gitleaks >/dev/null || { echo 'Gitleaks v8 is required for staged secret scanning.' >&2; exit 1; }
gitleaks protect --staged --redact --no-banner
