#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}" "${BACKUP_PUBLIC_KEY:?Set the age recipient public key}"
dest="${1:?Supply a new backup filename}"
if [[ -e "$dest" ]]; then echo "Destination already exists" >&2; exit 1; fi
umask 077
tmp=$(mktemp "${dest}.XXXXXX")
trap 'rm -f "$tmp"' EXIT
pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-acl | age --recipient "$BACKUP_PUBLIC_KEY" > "$tmp"
test -s "$tmp"
ln "$tmp" "$dest"
