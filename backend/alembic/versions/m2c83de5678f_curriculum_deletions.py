"""Preserve deleted curriculum identities and guard automatic submission merges."""

from alembic import op
import sqlalchemy as sa

revision = "m2c83de5678f"
down_revision = "m1b72cd4567e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "curriculumdeletion",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("deleted_at", sa.DateTime(), nullable=False),
    )
    # Backfill retired IDs with a durable authoring receipt. Historical REST-only
    # deletions left no verifiable identity, so an absent UPDATE never creates.
    op.execute("""
        INSERT INTO curriculumdeletion (id, deleted_at)
        SELECT t.entity_id, CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM transactionlog AS t
        WHERE t.entity_type IN ('module', 'assignment')
          AND t.action <> 'COMPLETE_MODULE'
          AND NOT EXISTS (SELECT 1 FROM module m WHERE m.id = t.entity_id)
          AND NOT EXISTS (SELECT 1 FROM assignment a WHERE a.id = t.entity_id)
        GROUP BY t.entity_id
    """)
    op.add_column("submission", sa.Column("merge_transaction_id", sa.Uuid(), nullable=True))
    # For an older v3 merge, keep the matching receipt as the reference. A
    # revision jump alone is not proof that the server changed the text.
    op.execute("""
        UPDATE submission s SET merge_transaction_id = t.id
        FROM transactionlog t
        WHERE t.entity_type = 'submission' AND t.entity_id = s.id
          AND t.user_id = s.student_id AND t.applied_version = s.version
          AND t.schema_version = 3 AND t.payload->>'content' <> s.content
    """)


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT 1 FROM curriculumdeletion LIMIT 1")):
        raise RuntimeError("Archive curriculum deletions before downgrading.")
    op.drop_column("submission", "merge_transaction_id")
    op.drop_table("curriculumdeletion")
