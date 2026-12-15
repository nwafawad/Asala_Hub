"""Record the answer lineage and the educator's grade status on each submission."""
from alembic import op
import sqlalchemy as sa

revision = "q71d83c01234"
down_revision = "p60c72b90123"
branch_labels = None
depends_on = None


def upgrade():
    # Existing rows keep nulls. Reads report a scored legacy row as 'graded', and
    # clients fall back to their older receipt checks until the next answer write.
    op.add_column("submission", sa.Column("grade_status", sa.String(), nullable=True))
    op.add_column("submission", sa.Column("answer_sequence", sa.BigInteger(), nullable=True))


def downgrade():
    op.drop_column("submission", "answer_sequence")
    op.drop_column("submission", "grade_status")
