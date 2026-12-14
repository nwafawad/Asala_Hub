"""Restore rehearsals only use a temporary, socket-only PostgreSQL cluster."""

import gzip
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlmodel import Session, SQLModel

from app.models import User, UserRole

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ("initdb", "pg_ctl", "psql", "pg_dump", "gzip", "bash")
pytestmark = pytest.mark.skipif(
    os.name != "posix" or os.geteuid() == 0 or not all(map(shutil.which, TOOLS)),
    reason="Requires local PostgreSQL server and client binaries and a non-root account",
)


def test_restore_preserves_existing_database():
    # A short directory also fits the Unix socket path limit on macOS.
    with tempfile.TemporaryDirectory(dir="/tmp") as temporary:
        work = Path(temporary)
        pgdata = work / "cluster"
        env = {
            "PATH": os.environ["PATH"], "HOME": temporary, "PGHOST": temporary,
            "PGPORT": "5432", "PGUSER": "review", "PGDATABASE": "postgres",
            "POSTGRES_HOST": temporary, "POSTGRES_USER": "review", "POSTGRES_DB": "source",
            "BACKUP_DIR": str(work), "LC_ALL": "C",
        }

        def run(*args, check=True):
            return subprocess.run(args, env=env, cwd=ROOT, capture_output=True,
                                  text=True, check=check, timeout=45)

        def sql(statement, database="postgres"):
            return run("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database,
                       "-c", statement).stdout.strip()

        run("initdb", "-D", pgdata, "-U", "review", "--auth-host=reject", "--auth-local=trust",
            "--locale=C", "-E", "UTF8")
        run("pg_ctl", "-D", pgdata, "-l", work / "pg.log", "-w",
            "-o", f"-c listen_addresses='' -k {temporary}", "start")
        try:
            assert Path(sql("SHOW data_directory")).resolve() == pgdata.resolve()
            sql("CREATE DATABASE source")
            sql("CREATE DATABASE target")
            sql("CREATE TABLE original AS SELECT 42 AS id", "target")
            oid = sql("SELECT oid FROM pg_database WHERE datname='target'")
            # Simulate the complete schema, including any tables created by older seeders.
            engine = create_engine(URL.create("postgresql", username="review", database="source",
                                              query={"host": temporary, "port": "5432"}))
            try:
                SQLModel.metadata.create_all(engine)
                with Session(engine) as session:
                    session.add(User(email="test@example.org", role=UserRole.student,
                                     full_name="Sample", password_hash="disabled"))
                    session.commit()
            finally:
                engine.dispose()
            head = ScriptDirectory(str(ROOT / "backend/alembic")).get_current_head()
            sql("CREATE TABLE alembic_version (version_num text)", "source")
            sql(f"INSERT INTO alembic_version VALUES ('{head}')", "source")
            run("sh", "scripts/backup.sh")
            archive, = work.glob("asalahub_backup_*.sql.gz")
            content = gzip.decompress(archive.read_bytes())
            footer = b"-- PostgreSQL database dump complete"
            assert footer in content

            def restore(path):
                return run("bash", "scripts/restore.sh", path, temporary, "5432",
                           "review", "target", check=False)

            def reject(name, contents):
                path = work / name
                path.write_bytes(contents)
                result = restore(path)
                assert result.returncode != 0 and "SUCCESSFUL" not in result.stdout, name
                assert sql("SELECT oid FROM pg_database WHERE datname='target'") == oid
                assert sql("SELECT id FROM original", "target") == "42"
                assert sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'asala_%'") == "0"

            reject("broken.sql.gz", b"broken")
            reject("partial.sql", content.split(footer)[0])
            reject("wrong.sql", content.replace(head.encode(), b"obsolete"))
            reject("failed.sql", content.replace(footer, b"SELECT 1/0;\n" + footer))
            reject("schema.sql", content.replace(footer, b"DROP TABLE public.backup_status;\n" + footer))
            reject("empty.sql", content.replace(footer, b'DELETE FROM public."user";\n' + footer))

            result = restore(archive)
            assert result.returncode == 0 and "SUCCESSFUL" in result.stdout, result.stderr
            assert sql('SELECT full_name FROM public."user"', "target") == "Sample"
            old = sql(f"SELECT datname FROM pg_database WHERE oid={oid}")
            assert old.startswith("asala_previous_")
            assert sql("SELECT id FROM original", old) == "42"
        finally:
            run("pg_ctl", "-D", pgdata, "-m", "fast", "-w", "stop")
