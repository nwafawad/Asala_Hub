"""Persist external backup receipts independently of the Render filesystem."""

from alembic import op
import sqlalchemy as sa

revision = "j8e49fa1234b"
down_revision = "i7d38e90123a"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "backup_status",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("completed_at", sa.DateTime(), nullable=False),
        sa.Column("success", sa.Boolean(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_backup_status_singleton"),
    )


def downgrade():
    op.drop_table("backup_status")
