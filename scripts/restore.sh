#!/usr/bin/env bash
# Restore a trusted plain pg_dump from scripts/backup.sh, using the matching checkout.
set -euo pipefail
umask 077

if [[ $# -lt 1 || $# -gt 5 || ! -s "$1" ]]; then
    echo "Usage: $0 backup.sql[.gz] [host] [port] [user] [database]" >&2
    exit 2
fi
archive=$1
export PGHOST="${2:-${POSTGRES_HOST:-${PGHOST:-localhost}}}"
export PGPORT="${3:-${POSTGRES_PORT:-${PGPORT:-5432}}}"
export PGUSER="${4:-${POSTGRES_USER:-${PGUSER:-postgres}}}"
target="${5:-${POSTGRES_DB:-asalahub}}"
if [[ -n ${POSTGRES_PASSWORD:-} ]]; then export PGPASSWORD="$POSTGRES_PASSWORD"; fi
if [[ ! $target =~ ^[a-zA-Z_][a-zA-Z_0-9-]{0,62}$ || $target =~ ^(postgres|template[01])$ ]]; then
    echo "Invalid or reserved target database name" >&2
    exit 2
fi

backend=$(cd "$(dirname "$0")/../backend" && pwd)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/asala-restore.XXXXXXXX")
stage=""
db() { psql -X -w -qAt -v ON_ERROR_STOP=1 -d "$@"; }
cleanup() {
    if [[ -n $stage ]]; then
        db postgres -v stage="$stage" <<'SQL' || echo "Inspect staging database $stage" >&2
DROP DATABASE IF EXISTS :"stage";
SQL
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Snapshot once. A failed gzip CRC or read must stop before reaching PostgreSQL.
case $archive in
    *.gz) gzip -dc -- "$archive" > "$scratch/dump.sql" ;;
    *) cat -- "$archive" > "$scratch/dump.sql" ;;
esac

# A valid gzip stream or syntactically valid SQL prefix can still be incomplete.
# Recent PG16 releases add a matching restrict/unrestrict pair around plain dumps.
(
    cd "$backend"
    python3 - "$scratch/dump.sql" <<'PY'
import re
import sys

from alembic.script import ScriptDirectory
from sqlalchemy.dialects.postgresql import dialect
from sqlmodel import SQLModel
import app.models  # register every table

with open(sys.argv[1], "rb") as dump:
    start = dump.read(4096)
    dump.seek(max(0, dump.seek(0, 2) - 4096))
    end = dump.read()
if not re.search(rb"(?m)^-- PostgreSQL database dump\r?$", start):
    sys.exit("Expected a plain PostgreSQL dump")
guard = re.search(rb"(?m)^\\restrict (\w+)\r?$", start)
footer = rb"(?m)^-- PostgreSQL database dump complete\r?\n--\r?\n"
if guard:
    footer += rb"\s*\\unrestrict " + re.escape(guard[1])
if not re.search(footer + rb"\s*\Z", end):
    sys.exit("Incomplete PostgreSQL dump")

head = ScriptDirectory("alembic").get_current_head()
if not head or not re.fullmatch(r"[A-Za-z0-9_]+", head):
    sys.exit("Expected one Alembic head")
# Force name resolution of every model column, even for empty tables.
quote = dialect().identifier_preparer.quote
for table in SQLModel.metadata.sorted_tables:
    columns = ", ".join(quote(col.name) for col in table.columns)
    print(f"SELECT {columns} FROM public.{quote(table.name)} LIMIT 0;")
print(f"""SELECT count(*) = 1 AND min(version_num) = '{head}'
          AND EXISTS (SELECT 1 FROM public."user")
          FROM public.alembic_version;""")
PY
) > "$scratch/validate.sql"
# This workflow accepts only single-database dumps without --create.
if LC_ALL=C grep -Eq '^\\(connect|c)([[:space:]]|$)' "$scratch/dump.sql"; then
    echo "The dump must not switch databases" >&2
    exit 1
fi

# Private, collision-resistant names stay below PostgreSQL's 63-byte limit.
suffix=$(db postgres -c "SELECT replace(gen_random_uuid()::text, '-', '')")
[[ $suffix =~ ^[0-9a-f]{32}$ ]]
candidate="asala_stage_$suffix"
previous="asala_previous_$suffix"
original=$(db postgres -v target="$target" <<'SQL'
SELECT coalesce((SELECT oid FROM pg_database WHERE datname = :'target'), 0);
SQL
)
[[ $original =~ ^[0-9]+$ ]]
db postgres -v stage="$candidate" <<'SQL'
CREATE DATABASE :"stage" TEMPLATE template0 ALLOW_CONNECTIONS false;
SQL
stage=$candidate
db postgres -v stage="$stage" <<'SQL'
REVOKE ALL ON DATABASE :"stage" FROM PUBLIC;
ALTER DATABASE :"stage" ALLOW_CONNECTIONS true;
SQL

# COPY errors can include whole rows with private information. Never echo those.
if ! db "$stage" --single-transaction -f "$scratch/dump.sql" >/dev/null 2>"$scratch/sql-errors"; then
    echo "Restore failed while loading the staging database" >&2
    exit 1
fi
valid=$(db "$stage" -f "$scratch/validate.sql")
if [[ $valid != t ]]; then
    echo "Staged database has the wrong Alembic revision or no users" >&2
    exit 1
fi

# Both renames are transactional in PostgreSQL. A busy target, race or second
# rename failure rolls back the first rename without terminating any sessions.
db postgres -v target="$target" -v original="$original" -v previous="$previous" -v stage="$stage" <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT :'original'::oid <> 0 AS replacing \gset
\if :replacing
    ALTER DATABASE :"target" RENAME TO :"previous";
    -- A concurrent cutover under the same name must abort this transaction.
    CREATE TEMP TABLE expected_target (matches boolean NOT NULL CHECK (matches)) ON COMMIT DROP;
    INSERT INTO expected_target VALUES (
        (SELECT oid = :'original'::oid FROM pg_database WHERE datname = :'previous')
    );
\endif
ALTER DATABASE :"stage" RENAME TO :"target";
COMMIT;
SQL
stage=""
if [[ $original != 0 ]]; then echo "Original database preserved as $previous"; fi
echo "Restoration SUCCESSFUL for $target"
