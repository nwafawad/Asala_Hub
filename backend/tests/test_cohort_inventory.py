"""The cohort preflight must leave accounts, school records and log payloads alone."""

from uuid import uuid4

from app.models import (
    AccountStatus, Assignment, Course, Submission, SyncStatus, TransactionLog, User, UserRole, get_naive_utc_now,
)
from app.scripts.cohort_inventory import inventory


def test_empty_inventory_does_not_flush_pending_changes(session):
    student = User(full_name="Pending", email="pending@example.org", role=UserRole.student, password_hash="-")
    session.add(student)
    assert set(inventory(session).values()) == {0}
    assert student in session.new


def test_inventory_counts_distinct_learners_including_past_work(session, test_student, test_educator):
    former = User(full_name="Former", email="former@example.org", role=UserRole.student,
                  status=AccountStatus.suspended, password_hash="-")
    course = Course(educator_id=test_educator.id, title="Course", description="")
    deleted = Course(educator_id=test_educator.id, title="Retired", description="", is_deleted=True)
    session.add_all([former, course, deleted])
    tasks = [Assignment(course_id=course.id, title=name, description="") for name in ("One", "Two")]
    session.add_all(tasks)
    session.flush()
    session.add_all([
        Submission(assignment_id=task.id, student_id=test_student.id, content="Private", sync_status=SyncStatus.synced) for task in tasks
    ])
    session.add(Submission(assignment_id=tasks[0].id, student_id=former.id, content="Private", sync_status=SyncStatus.synced))
    now = get_naive_utc_now()
    for entity, delivered in [("cohort_enrollment", now), ("module_progress", None)]:
        session.add(TransactionLog(user_id=test_student.id, entity_type=entity, entity_id=uuid4(),
                                   payload={"secret": "Private"}, client_timestamp=now, synced_at=delivered))
    session.commit()
    assert inventory(session) == {
        "active_students": 1, "nondeleted_courses": 1, "students_with_work": 2,
        "legacy_roster_transactions": 1, "unsent_campus_records": 1,
    }
