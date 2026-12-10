#!/usr/bin/env bash
# Starts the local backend: Supabase (Postgres + Auth) and PowerSync, all in Docker.
set -euo pipefail
cd "$(dirname "$0")/.."

KEYS=supabase/signing_keys.json
if [ ! -s "$KEYS" ]; then
  echo "Generating an ES256 signing key for local Supabase Auth..."
  echo "[]" > "$KEYS"
  npx supabase gen signing-key --algorithm ES256 --append
fi

npx supabase start

# PowerSync keeps its bucket storage in a separate database.
docker exec supabase_db_teseo psql -U postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname = 'powersync_storage'" | grep -q 1 \
  || docker exec supabase_db_teseo psql -U postgres -c "CREATE DATABASE powersync_storage"

docker compose -f powersync/compose.yaml up -d --wait

ENV_FILE=apps/app/.env.local
if [ ! -f "$ENV_FILE" ]; then
  # Publishable key printed by `supabase status`.
  KEY=$(npx supabase status -o env 2>/dev/null | sed -n 's/^PUBLISHABLE_KEY="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')
  if [ -z "$KEY" ]; then
    KEY=$(npx supabase status -o env 2>/dev/null | sed -n 's/^ANON_KEY="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')
  fi
  cat > "$ENV_FILE" <<ENV
EXPO_PUBLIC_SUPABASE_URL=http://localhost:54321
EXPO_PUBLIC_SUPABASE_ANON_KEY=$KEY
EXPO_PUBLIC_POWERSYNC_URL=http://localhost:8080
ENV
  echo "Wrote $ENV_FILE"
fi

echo
echo "Local backend is up:"
echo "  Supabase API     http://localhost:54321"
echo "  Supabase Studio  http://localhost:54323"
echo "  PowerSync        http://localhost:8080"
echo "Run the app with: npm run web"
