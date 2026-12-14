"""Keep a module's assessment generation even while it is ungraded."""
from alembic import op
import sqlalchemy as sa

revision = "p60c72b90123"
down_revision = "o5fb61a89012"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("module", sa.Column("assessment_generation", sa.Integer(), nullable=False, server_default="0"))


def downgrade():
    op.drop_column("module", "assessment_generation")
