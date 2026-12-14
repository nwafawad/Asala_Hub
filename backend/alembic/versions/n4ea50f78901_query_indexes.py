"""Match model indexes and keep just one index per unique identity."""
from alembic import op
import sqlalchemy as sa

revision = "n4ea50f78901"
down_revision = "m3d94ef67890"
branch_labels = None
depends_on = None

NEW = {
    "course": ("idx_course_active_created", ["is_deleted", "created_at"]),
    "assignment": ("idx_assignment_course_due", ["course_id", "due_date"]),
}
TABLES = ("assignment", "course", "module", "submission", "transactionlog", "user")
PAIR = ["assignment_id", "student_id"]


def upgrade():
    inspector = sa.inspect(op.get_bind())
    uniques = inspector.get_unique_constraints("submission")
    if not any(u["column_names"] == PAIR for u in uniques):
        raise RuntimeError("Reconcile submission uniqueness before removing duplicate indexes.")
    for table in TABLES:
        indexes = {i["name"]: i for i in inspector.get_indexes(table)}
        if table in NEW:
            name, fields = NEW[table]
            if name not in indexes:
                op.create_index(name, table, fields)
            elif indexes[name]["column_names"] != fields:
                raise RuntimeError(f"Inspect incompatible existing index {name}")
        duplicates = {}
        if inspector.get_pk_constraint(table)["constrained_columns"] == ["id"]:
            duplicates[f"ix_{table}_id"] = ["id"]
        if table == "submission":
            duplicates["idx_submission_assignment_student"] = PAIR
        for name, fields in duplicates.items():
            index = indexes.get(name)
            if index and not index["unique"] and index["column_names"] == fields:
                op.drop_index(name, table_name=table)


def downgrade():
    for table, (name, _) in NEW.items():
        op.drop_index(name, table_name=table)
    inspector = sa.inspect(op.get_bind())
    for table in TABLES:
        present = {index["name"] for index in inspector.get_indexes(table)}
        if f"ix_{table}_id" not in present:
            op.create_index(f"ix_{table}_id", table, ["id"])
        if table == "submission" and "idx_submission_assignment_student" not in present:
            op.create_index("idx_submission_assignment_student", "submission", PAIR)
