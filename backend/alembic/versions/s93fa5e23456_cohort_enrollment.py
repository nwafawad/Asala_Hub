"""Add explicit cohort membership, change receipts and new-account onboarding."""

from alembic import op
import sqlalchemy as sa


revision = "s93fa5e23456"
down_revision = "r82e94d12345"
branch_labels = None
depends_on = None


def _identity():
    return (
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def upgrade():
    # Old submissions, local roster edits and must_change_password flags are not
    # authoritative placements or evidence of an account's first-ever sign-in.
    op.create_table(
        "cohort", *_identity(),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("term", sa.String(), nullable=False),
        sa.Column("program", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.UniqueConstraint("code", name="uq_cohort_code"),
        sa.CheckConstraint("status IN ('draft', 'active', 'archived')", name="ck_cohort_status"),
        sa.CheckConstraint("revision > 0", name="ck_cohort_revision"),
    )
    op.create_index("ix_cohort_status_id", "cohort", ["status", "id"])

    op.create_table(
        "cohortmember", *_identity(),
        sa.Column("cohort_id", sa.Uuid(), sa.ForeignKey("cohort.id"), nullable=False),
        sa.Column("student_id", sa.Uuid(), sa.ForeignKey("user.id"), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.UniqueConstraint("cohort_id", "student_id", name="uq_cohortmember_student"),
        sa.CheckConstraint(
            "status IN ('active', 'suspended', 'completed', 'withdrawn')", name="ck_cohortmember_status",
        ),
    )
    op.create_index("ix_cohortmember_student_status", "cohortmember", ["student_id", "status", "cohort_id"])

    op.create_table(
        "cohortcourse", *_identity(),
        sa.Column("cohort_id", sa.Uuid(), sa.ForeignKey("cohort.id"), nullable=False),
        sa.Column("course_id", sa.Uuid(), sa.ForeignKey("course.id"), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("cohort_id", "course_id", name="uq_cohortcourse_course"),
    )
    op.create_index("ix_cohortcourse_course_enabled", "cohortcourse", ["course_id", "enabled", "cohort_id"])

    op.create_table(
        "cohortreceipt", *_identity(),
        sa.Column("actor_id", sa.Uuid(), sa.ForeignKey("user.id"), nullable=False),
        sa.Column("digest", sa.String(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )
    op.create_index("ix_cohortreceipt_actor_id", "cohortreceipt", ["actor_id"])

    op.create_table(
        "firstlogin",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )


def downgrade():
    op.drop_table("firstlogin")
    op.drop_table("cohortreceipt")
    op.drop_table("cohortcourse")
    op.drop_table("cohortmember")
    op.drop_table("cohort")
