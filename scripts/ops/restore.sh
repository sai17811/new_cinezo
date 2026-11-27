#!/usr/bin/env bash
set -euo pipefail
: "${RESTORE_DATABASE_URL:?Set an empty restore database URL}" "${AGE_IDENTITY_FILE:?Set age private key file path}"
archive="${1:?Supply encrypted backup file}"
count=$(psql "$RESTORE_DATABASE_URL" -XAtc "select count(*) from pg_tables where schemaname='public'")
if [[ "$count" != 0 ]]; then echo "Restore target must be empty" >&2; exit 1; fi
age --decrypt --identity "$AGE_IDENTITY_FILE" "$archive" | pg_restore --single-transaction --exit-on-error --no-owner --no-acl --dbname="$RESTORE_DATABASE_URL"
psql "$RESTORE_DATABASE_URL" -Xv ON_ERROR_STOP=1 -c 'select version from schema_versions order by version' -c 'select state,count(*) from orders group by state'
