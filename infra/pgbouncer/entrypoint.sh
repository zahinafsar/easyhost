#!/bin/sh
set -e

: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
: "${POOL_MODE:?POOL_MODE is required}"
: "${TLS_CERT_FILE:?TLS_CERT_FILE is required}"
: "${TLS_KEY_FILE:?TLS_KEY_FILE is required}"

case "$POOL_MODE" in
  transaction|session) ;;
  *) echo "POOL_MODE must be transaction or session" >&2; exit 1 ;;
esac

DIR=/etc/pgbouncer
CERT="$DIR/server.crt"
KEY="$DIR/server.key"
mkdir -p "$DIR"

install_tls() {
  cp -L "$TLS_CERT_FILE" "$CERT"
  cp -L "$TLS_KEY_FILE" "$KEY"
  chown pgbouncer "$CERT" "$KEY"
  chmod 600 "$KEY"
}

install_tls

ESCAPED=$(printf '%s' "$POSTGRES_PASSWORD" | sed 's/"/""/g')
printf '"easyhost" "%s"\n' "$ESCAPED" > "$DIR/userlist.txt"

cat > "$DIR/pgbouncer.ini" <<INI
[databases]
* = host=postgres port=5432

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
unix_socket_dir =
pool_mode = $POOL_MODE
auth_type = scram-sha-256
auth_file = $DIR/userlist.txt
auth_user = easyhost
auth_dbname = easyhost
auth_query = SELECT usename, passwd FROM pg_shadow WHERE usename = \$1
max_client_conn = 10000
default_pool_size = 3
min_pool_size = 0
reserve_pool_size = 0
max_db_connections = 5
server_idle_timeout = 60
server_lifetime = 3600
query_wait_timeout = 30
max_prepared_statements = 200
ignore_startup_parameters = extra_float_digits
client_tls_sslmode = require
client_tls_cert_file = $CERT
client_tls_key_file = $KEY
server_tls_sslmode = require
INI

chown -R pgbouncer "$DIR"
chmod 600 "$DIR/userlist.txt"

(
  while sleep 21600; do
    if ! cmp -s "$TLS_CERT_FILE" "$CERT"; then
      install_tls
      kill -HUP 1
    fi
  done
) &

exec su-exec pgbouncer pgbouncer "$DIR/pgbouncer.ini"
