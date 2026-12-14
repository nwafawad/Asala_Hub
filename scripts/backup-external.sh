#!/usr/bin/env bash
# Run on a trusted backup host with libpq credentials and a dedicated GPG key.
set -euo pipefail
umask 077
: "${PGDATABASE:?set the source database name}"
: "${BACKUP_DIR:?set the durable destination}"
: "${BACKUP_RECIPIENT:?set the GPG key fingerprint}"

receipt() {
    psql -Xq -v ON_ERROR_STOP=1 -v success="$1" -v bytes="$2" <<'SQL'
INSERT INTO backup_status (id, completed_at, success, size_bytes)
VALUES (1, CURRENT_TIMESTAMP AT TIME ZONE 'UTC', :'success'::boolean, :'bytes'::bigint)
ON CONFLICT (id) DO UPDATE SET completed_at = excluded.completed_at,
success = excluded.success, size_bytes = excluded.size_bytes;
SQL
}

tmp=''
finish() {
    result=$?
    if [[ -n "$tmp" ]]; then rm -f -- "$tmp"; fi
    if (( result != 0 )); then receipt false 0 || echo "Could not publish failure" >&2; fi
    exit "$result"
}
trap finish EXIT
mkdir -p "$BACKUP_DIR"
tmp=$(mktemp "$BACKUP_DIR/.asala.XXXXXXXX")
target="$BACKUP_DIR/asala-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
pg_dump --no-password --format=custom --exclude-table-data=public.backup_status |
    gpg --batch --encrypt --recipient "$BACKUP_RECIPIENT" > "$tmp"
# Read the complete encrypted archive through the restore tool before publishing.
gpg --batch --decrypt "$tmp" | pg_restore --file=/dev/null
bytes=$(wc -c < "$tmp" | tr -d ' ')
test "$bytes" -gt 0
mv "$tmp" "$target"
tmp=''
receipt true "$bytes"
find "$BACKUP_DIR" -type f -name 'asala-????????T??????Z.dump.gpg' -mtime +14 -delete
