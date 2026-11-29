FROM alpine:3.22
RUN apk add --no-cache pgbouncer su-exec \
  && (id pgbouncer >/dev/null 2>&1 || adduser -S -D -H pgbouncer)
COPY entrypoint.sh /usr/local/bin/pgbouncer-entrypoint.sh
RUN chmod +x /usr/local/bin/pgbouncer-entrypoint.sh
EXPOSE 6432
ENTRYPOINT ["/usr/local/bin/pgbouncer-entrypoint.sh"]
