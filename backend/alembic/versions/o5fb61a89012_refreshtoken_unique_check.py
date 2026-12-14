"""Refuse legacy refresh-session tables with extra uniqueness rules.

m1b72cd4567e checked column shapes only. Token rotation inserts several rows per
user. Additional uniqueness rules can prohibit rotation or concurrent sessions.
Check installations that already passed m1b72cd4567e.
"""
from alembic import op
import sqlalchemy as sa

revision = "o5fb61a89012"
down_revision = "n4ea50f78901"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    found = [
        (u.get("name"), u["column_names"])
        for u in inspector.get_unique_constraints("refreshtoken")
    ]
    found += [
        (i["name"], i["column_names"])
        for i in inspector.get_indexes("refreshtoken")
        if i.get("unique")
    ]
    for name, columns in found:
        if not {"id", "token_hash"}.intersection(columns):
            raise RuntimeError(
                f"Incompatible refreshtoken uniqueness {name!r} on {columns}. "
                "Review this constraint and allow multiple sessions per user before upgrading."
            )


def downgrade():
    pass
