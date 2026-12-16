"""Read aggregate counts before or after the cohort migration.

Run from backend with python -m app.scripts.cohort_inventory.
The server cannot count work still held exclusively on learners' devices.
"""

import json

from sqlmodel import Session, col, func, select

from app.core.database import engine
from app.models import AccountStatus, Course, Submission, TransactionLog, User, UserRole


def inventory(session: Session) -> dict[str, int]:
    """Use one database snapshot and only columns present before cohort support."""
    counts = {
        "active_students": select(func.count(User.id)).where(
            User.role == UserRole.student, User.status == AccountStatus.active,
        ),
        "nondeleted_courses": select(func.count(Course.id)).where(col(Course.is_deleted).is_(False)),
        "students_with_work": select(func.count(col(Submission.student_id).distinct())).where(
            col(Submission.is_deleted).is_(False),
        ),
        "legacy_roster_transactions": select(func.count(TransactionLog.id)).where(
            TransactionLog.entity_type == "cohort_enrollment",
        ),
        "unsent_campus_records": select(func.count(TransactionLog.id)).where(
            col(TransactionLog.synced_at).is_(None),
        ),
    }
    with session.no_autoflush:
        row = session.exec(select(*(query.scalar_subquery() for query in counts.values()))).one()
    return dict(zip(counts, row, strict=True))


if __name__ == "__main__":
    with Session(engine) as db:
        print(json.dumps(inventory(db), sort_keys=True))
