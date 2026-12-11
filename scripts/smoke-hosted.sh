#!/usr/bin/env bash
# Runs the E2E suite against the hosted backend (Supabase + PowerSync Cloud) as the
# dedicated test user. Never use your own account: the tests write and delete rows.
#
# Backend URLs and the publishable key come from apps/app/.env.local (or TESEO_E2E_* env).
# The test user comes from TESEO_E2E_EMAIL / TESEO_E2E_PASSWORD, or on macOS from the
# Keychain item saved once with:
#   security add-generic-password -s teseo-e2e -a <test-user-email> -w
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=apps/app/.env.local
read_env() {
  [ -f "$ENV_FILE" ] && sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" "$ENV_FILE" | tail -1
}

export TESEO_E2E_TARGET=hosted
export TESEO_E2E_SUPABASE_URL="${TESEO_E2E_SUPABASE_URL:-$(read_env EXPO_PUBLIC_SUPABASE_URL)}"
export TESEO_E2E_ANON_KEY="${TESEO_E2E_ANON_KEY:-$(read_env EXPO_PUBLIC_SUPABASE_ANON_KEY)}"
export TESEO_E2E_POWERSYNC_URL="${TESEO_E2E_POWERSYNC_URL:-$(read_env EXPO_PUBLIC_POWERSYNC_URL)}"

case "$TESEO_E2E_SUPABASE_URL" in
  "" ) echo "No hosted Supabase URL: set TESEO_E2E_SUPABASE_URL or $ENV_FILE." >&2; exit 1 ;;
  *localhost*|*127.0.0.1*) echo "$ENV_FILE points at the local stack; use npm run test:e2e for that." >&2; exit 1 ;;
esac

if [ -z "${TESEO_E2E_PASSWORD:-}" ] && command -v security >/dev/null; then
  if ITEM=$(security find-generic-password -s teseo-e2e 2>/dev/null); then
    export TESEO_E2E_EMAIL="${TESEO_E2E_EMAIL:-$(sed -n 's/.*"acct"<blob>="\(.*\)"/\1/p' <<<"$ITEM")}"
    TESEO_E2E_PASSWORD=$(security find-generic-password -s teseo-e2e -w)
    export TESEO_E2E_PASSWORD
  fi
fi
if [ -z "${TESEO_E2E_EMAIL:-}" ] || [ -z "${TESEO_E2E_PASSWORD:-}" ]; then
  echo "No test user: set TESEO_E2E_EMAIL and TESEO_E2E_PASSWORD, or add the teseo-e2e Keychain item (see the top of this script)." >&2
  exit 1
fi

echo "Smoke testing $TESEO_E2E_SUPABASE_URL as $TESEO_E2E_EMAIL"
exec npm --workspace e2e test -- "$@"
