"""Keep unconfirmed relay failures visible without acknowledging them."""
from alembic import op
import sqlalchemy as sa

revision = "m3d94ef67890"
down_revision = "m2c83de5678f"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("transactionlog", sa.Column("relay_retry_at", sa.DateTime(), nullable=True))
    op.add_column("transactionlog", sa.Column("relay_blocked_at", sa.DateTime(), nullable=True))


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT 1 FROM transactionlog WHERE relay_blocked_at IS NOT NULL LIMIT 1")):
        raise RuntimeError("Reconcile blocked campus transactions before downgrading.")
    op.drop_column("transactionlog", "relay_blocked_at")
    op.drop_column("transactionlog", "relay_retry_at")
