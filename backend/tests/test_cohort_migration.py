"""Verify that enrollment is explicit and remains unique after migration."""

import os
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.models import (
    AdminActionType, AdminAuditEvent, Cohort, CohortCourse, CohortMember, CohortReceipt,
    Course, FirstLogin, TransactionLog, User, UserRole, get_naive_utc_now,
)
from app.scripts.cohort_inventory import inventory
from test_sync_postgres import migrate, pg  # noqa: F401  (disposable PostgreSQL schema)


def _check_constraints(session, student_id, course_id):
    group = Cohort(code="SE1", name="Year One", term="2026")
    session.add(group)
    session.flush()
    session.add_all([
        CohortMember(cohort_id=group.id, student_id=student_id),
        CohortCourse(cohort_id=group.id, course_id=course_id),
    ])
    session.flush()
    for invalid in (
        Cohort(code="SE1", name="Duplicate", term="2026"),
        Cohort(code="SE2", name="Year Two", term="2026", revision=0),
        Cohort(code="SE3", name="Year Three", term="2026", status="invalid"),
        CohortMember(cohort_id=group.id, student_id=student_id, status="withdrawn"),
        CohortCourse(cohort_id=group.id, course_id=course_id, enabled=False),
    ):
        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(invalid)
            session.flush()
    membership = session.exec(select(CohortMember)).one()
    with pytest.raises(IntegrityError), session.begin_nested():
        membership.status = "invalid"
        session.flush()
    assert membership.status == "active"
    assert session.exec(select(CohortCourse)).one().enabled


def test_sqlite_cohort_constraints(session, test_student, test_educator):
    course = Course(educator_id=test_educator.id, title="Course", description="")
    session.add(course)
    session.flush()
    _check_constraints(session, test_student.id, course.id)


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Requires isolated PostgreSQL")
@pytest.mark.parametrize("pg", ["r82e94d12345"], indirect=True)
def test_upgrade_preserves_legacy_data_without_inferring_access(pg):
    student, educator, admin, course, op_id = (uuid4() for _ in range(5))
    with Session(pg) as session:
        for actor, role in ((student, UserRole.student), (educator, UserRole.educator), (admin, UserRole.admin)):
            session.add(User(id=actor, full_name="Test", email=f"{actor}@example.org", role=role,
                             password_hash="disabled", must_change_password=True))
        session.flush()
        session.add(Course(id=course, educator_id=educator, title="Course", description=""))
        session.add(TransactionLog(
            entity_id=uuid4(), entity_type="cohort_enrollment", action="UPDATE_ROSTER",
            user_id=educator, server_sequence=1,
            payload={"studentId": str(student), "courseId": str(course)}, client_timestamp=get_naive_utc_now(),
        ))
        session.commit()
        before = inventory(session)
    migrate("head")
    with Session(pg) as session:
        assert before["legacy_roster_transactions"] == 1
        assert inventory(session) == before
        assert session.get(User, student).must_change_password
        for table in (Cohort, CohortMember, CohortCourse, CohortReceipt, FirstLogin):
            assert not session.exec(select(table)).all()
        _check_constraints(session, student, course)
        session.add(CohortReceipt(id=op_id, actor_id=admin, digest="sample", result={"revision": 1}))
        session.add(AdminAuditEvent(actor_id=admin, action_type=AdminActionType.cohort_changed))
        session.commit()
    with Session(pg) as session:
        assert session.get(CohortReceipt, op_id).result == {"revision": 1}
        assert session.exec(select(AdminAuditEvent)).one().action_type == AdminActionType.cohort_changed
