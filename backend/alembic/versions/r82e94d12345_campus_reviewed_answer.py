"""Bind campus grades to the exact answer that was reviewed."""
from alembic import op
import sqlalchemy as sa

revision = "r82e94d12345"
down_revision = "q71d83c01234"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("transactionlog", sa.Column("reviewed_answer", sa.String(length=64), nullable=True))


def downgrade():
    op.drop_column("transactionlog", "reviewed_answer")
