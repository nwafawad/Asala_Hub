import os
import sys
from logging.config import fileConfig

from alembic import context
from alembic.ddl.base import AddColumn
from sqlalchemy import DefaultClause, engine_from_config, event, pool, text

# Add backend directory to sys.path so we can import app modules
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from sqlmodel import SQLModel
# Import all models to register them on SQLModel.metadata
from app.models import * 
from app.core.config import settings

# This is the Alembic Config object
config = context.config

# Only the CLI owns the process logger. Embedded migration callers already
# manage logging, including health monitoring and the test runner.
if config.config_file_name is not None and config.cmd_opts is not None:
    fileConfig(config.config_file_name)

# Target metadata for autogenerate support
target_metadata = SQLModel.metadata

def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode."""
    url = settings.normalized_database_url
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


# Revision 467567e12720 adds four NOT NULL columns without backfills.
# Keep the published revision intact. Apply defaults only when PostgreSQL
# executes these column additions from its parent.
def backfill_legacy_columns(conn, clauseelement, multiparams, params, execution_options):
    if not isinstance(clauseelement, AddColumn) or clauseelement.table_name not in ("course", "submission"):
        return
    column = clauseelement.column
    default = {"version": "1", "is_deleted": "false"}.get(column.name)
    if default and context.get_context().get_current_revision() == "d2e83f45678b":
        column.server_default = DefaultClause(text(default))


def remove_legacy_defaults(*, ctx, step, **kwargs):
    if step.is_upgrade and not step.is_stamp and step.up_revision_id == "467567e12720":
        for table in ("course", "submission"):
            ctx.connection.exec_driver_sql(
                f"ALTER TABLE {table} ALTER COLUMN version DROP DEFAULT, ALTER COLUMN is_deleted DROP DEFAULT"
            )


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""
    configuration = config.get_section(config.config_ini_section) or {}
    configuration["sqlalchemy.url"] = settings.normalized_database_url
    
    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        if connection.dialect.name == "postgresql":
            event.listen(connection, "before_execute", backfill_legacy_columns)
        context.configure(
            connection=connection, target_metadata=target_metadata,
            on_version_apply=remove_legacy_defaults if connection.dialect.name == "postgresql" else (),
        )

        with context.begin_transaction():
            context.run_migrations()

if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
