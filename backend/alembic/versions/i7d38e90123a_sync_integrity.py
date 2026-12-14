"""Enforce durable submission and sync identities, including existing module assignments."""

from alembic import op
import sqlalchemy as sa

revision = "i7d38e90123a"
down_revision = "h6c27d89012f"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    for table, keys in (("submission", "assignment_id, student_id"), ("transactionlog", "server_sequence")):
        if connection.scalar(sa.text(f"SELECT 1 FROM {table} GROUP BY {keys} HAVING count(*) > 1 LIMIT 1")):
            raise RuntimeError(f"Resolve duplicate {table} ({keys}) before upgrading. No records removed.")
    if connection.scalar(sa.text("""
        SELECT 1 FROM module m JOIN assignment a ON a.id = m.id
        WHERE m.course_id <> a.course_id LIMIT 1
    """)):
        raise RuntimeError("Resolve assignment/module ID collisions across courses before upgrading.")

    for name, typ in (("resolution_status", sa.String()), ("resolved_by", sa.Uuid()),
                      ("resolved_at", sa.DateTime()), ("resolution_note", sa.String()),
                      ("conflict_payload", sa.JSON()), ("attachments", sa.JSON()), ("feedback", sa.String())):
        op.add_column("submission", sa.Column(name, typ, nullable=True))
    op.create_foreign_key("fk_submission_resolved_by", "submission", "user", ["resolved_by"], ["id"])
    op.create_index("ix_submission_resolution_status", "submission", ["resolution_status"])
    op.create_index("idx_submission_conflict_unresolved", "submission", ["sync_status", "is_deleted", "resolution_status"])
    op.create_unique_constraint("uq_submission_assignment_student", "submission", ["assignment_id", "student_id"])
    op.add_column("transactionlog", sa.Column("applied_version", sa.Integer(), nullable=True))
    op.create_unique_constraint("uq_transactionlog_sequence", "transactionlog", ["server_sequence"])
    op.alter_column("assignment", "due_date", nullable=True)
    op.execute("""
        INSERT INTO assignment (id, course_id, title, description, due_date, created_at, updated_at)
        SELECT id, course_id, title, content, due_date, created_at, updated_at FROM module
        WHERE content_type = 'assignment' OR quiz_schema->>'isGradedAssignment' = 'true'
            OR quiz_schema->>'is_graded_assignment' = 'true'
        ON CONFLICT (id) DO NOTHING
    """)
    # The previous allocator could rewind the sequence. Never reuse an issued value.
    op.execute("""
        SELECT setval('tx_log_server_seq', GREATEST(
          (SELECT last_value FROM tx_log_server_seq),
          COALESCE((SELECT max(server_sequence) FROM transactionlog), 1)))
    """)


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT 1 FROM assignment WHERE due_date IS NULL LIMIT 1")):
        raise RuntimeError("Set due dates before restoring the original NOT NULL constraint.")
    op.alter_column("assignment", "due_date", nullable=False)
    op.drop_column("transactionlog", "applied_version")
    op.drop_constraint("uq_transactionlog_sequence", "transactionlog")
    op.drop_constraint("uq_submission_assignment_student", "submission")
    op.drop_index("idx_submission_conflict_unresolved", table_name="submission")
    op.drop_index("ix_submission_resolution_status", table_name="submission")
    op.drop_constraint("fk_submission_resolved_by", "submission")
    for name in ("feedback", "attachments", "conflict_payload", "resolution_note", "resolved_at", "resolved_by", "resolution_status"):
        op.drop_column("submission", name)
