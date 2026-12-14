"""Retain each rejected submission transaction separately from campus receipts."""

from alembic import op
import sqlalchemy as sa

revision = "l0a61bc3456d"
down_revision = "k9f50ab2345c"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "submissionconflict",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id"), nullable=False),
        sa.Column("submission_id", sa.Uuid(), sa.ForeignKey("submission.id"), nullable=False),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )
    op.create_index("ix_submissionconflict_submission_id", "submissionconflict", ["submission_id"])
    # Old unresolved submissions have no recoverable transaction ID. Their
    # existing payload remains reviewable until replaced or resolved.
    op.add_column("submission", sa.Column("conflict_transaction_id", sa.Uuid(), nullable=True))


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT 1 FROM submissionconflict LIMIT 1")):
        raise RuntimeError("Archive rejected transactions before downgrading.")
    op.drop_column("submission", "conflict_transaction_id")
    op.drop_table("submissionconflict")
