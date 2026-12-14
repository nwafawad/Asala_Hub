"""Manage the refresh-token table, including databases initialized by seed_admin."""

from alembic import op
import sqlalchemy as sa

revision = "k9f50ab2345c"
down_revision = "j8e49fa1234b"
branch_labels = None
depends_on = None

TABLE = "refreshtoken"


def upgrade():
    inspector = sa.inspect(op.get_bind())
    columns = {
        "id": sa.Uuid(), "user_id": sa.Uuid(), "token_hash": sa.String(),
        "created_at": sa.DateTime(), "updated_at": sa.DateTime(),
        "expires_at": sa.DateTime(), "is_revoked": sa.Boolean(),
    }
    if not inspector.has_table(TABLE):
        op.create_table(
            TABLE,
            *(sa.Column(name, kind, nullable=False) for name, kind in columns.items()),
            sa.PrimaryKeyConstraint("id"),
            sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        )
    else:
        # Older seeders called create_all. Never replace a populated session
        # table. Refuse an incompatible installation before stamping it current.
        existing = {col["name"]: col for col in inspector.get_columns(TABLE)}
        if any(name not in existing or existing[name]["nullable"]
               or not isinstance(existing[name]["type"], type(kind))
               for name, kind in columns.items()):
            raise RuntimeError("Incompatible refreshtoken columns. Inspect existing sessions before upgrading.")
        if inspector.get_pk_constraint(TABLE)["constrained_columns"] != ["id"] or not any(
            fk["constrained_columns"] == ["user_id"] and fk["referred_table"] == "user"
            and fk["referred_columns"] == ["id"] and fk["options"].get("ondelete") == "CASCADE"
            for fk in inspector.get_foreign_keys(TABLE)
        ):
            raise RuntimeError("Incompatible refreshtoken keys. Inspect existing sessions before upgrading.")

    indexes = {idx["name"]: idx for idx in inspector.get_indexes(TABLE)}
    for name, fields, unique in (
        ("idx_refresh_token_hash", ["token_hash"], True),
        ("idx_refresh_token_user_revoked", ["user_id", "is_revoked"], False),
        ("ix_refreshtoken_user_id", ["user_id"], False),
    ):
        if name not in indexes:
            op.create_index(name, TABLE, fields, unique=unique)
        elif indexes[name]["column_names"] != fields or bool(indexes[name]["unique"]) != unique:
            raise RuntimeError(f"Incompatible refreshtoken index {name}. Inspect before upgrading.")


def downgrade():
    # Earlier versions also require this table. It can predate this revision,
    # and dropping it would destroy existing sessions.
    pass
