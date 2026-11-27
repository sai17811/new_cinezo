#!/bin/sh
set -eu
: "${CINEZO_API_HOST:?Set CINEZO_API_HOST to the private Railway API hostname}"
: "${CINEZO_API_PORT:=3100}"
case "$CINEZO_API_HOST" in *[!a-zA-Z0-9.-]*|'') echo 'Invalid CINEZO_API_HOST' >&2; exit 1;; esac
case "$CINEZO_API_PORT" in *[!0-9]*|'') echo 'Invalid CINEZO_API_PORT' >&2; exit 1;; esac
# Restrict substitution to our two variables: nginx variables such as $host must stay intact.
envsubst '${CINEZO_API_HOST} ${CINEZO_API_PORT}' < /opt/cinezo/nginx.conf.template > /etc/nginx/conf.d/default.conf
exec nginx -g 'daemon off;'
