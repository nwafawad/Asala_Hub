"""Refuse incompatible seeded sessions and support import recovery."""

from alembic import op
import sqlalchemy as sa

revision = "m1b72cd4567e"
down_revision = "l0a61bc3456d"
branch_labels = None
depends_on = None


def upgrade():
    # k9f50ab2345c verified broad column types. Check their constraints too,
    # including installations that already completed that adoption.
    columns = {col["name"]: col for col in sa.inspect(op.get_bind()).get_columns("refreshtoken")}
    length = columns["token_hash"]["type"].length
    if length is not None and length < 64:
        raise RuntimeError("Incompatible refreshtoken.token_hash. Allow at least 64 characters.")
    for field in ("created_at", "updated_at", "expires_at"):
        if columns[field]["type"].timezone:
            raise RuntimeError(f"Incompatible refreshtoken.{field}. Convert to naive UTC before upgrading.")
    for name, column in columns.items():
        if name not in {"id", "user_id", "token_hash", "created_at", "updated_at", "expires_at", "is_revoked"}:
            if not column["nullable"] and not column["default"] and not column.get("computed") and not column.get("identity"):
                raise RuntimeError("Incompatible refreshtoken table. Inspect additional required columns.")

    op.create_table(
        "importreceipt",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), sa.ForeignKey("user.id"), nullable=False),
        sa.Column("file_digest", sa.String(), nullable=False),
        sa.Column("encrypted_result", sa.LargeBinary(), nullable=True),
    )


def downgrade():
    op.drop_table("importreceipt")
