"""Enforce current access for new writes while retaining previously accepted receipts."""

from concurrent.futures import ThreadPoolExecutor
import os
from threading import Event
from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlmodel import Session, select

from app.core.config import settings
from app.models import (
    Assignment, Cohort, CohortCourse, CohortMember, Course, Module, Submission, TransactionLog, User, UserRole,
)
from app.schemas.cohorts import CohortChange
from app.schemas.sync import SyncBatchRequest
from app.services.cohorts import apply_change, lock_placements, preview
from app.services.sync_service import process_sync_batch
from test_sync_integrity import answer, tx
from test_sync_postgres import pg  # noqa: F401


@pytest.fixture(autouse=True)
def enforce(monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")


def school(session):
    student, teacher, admin = uuid4(), uuid4(), uuid4()
    group, course, task = uuid4(), uuid4(), uuid4()
    for uid, role in ((student, UserRole.student), (teacher, UserRole.educator), (admin, UserRole.admin)):
        session.add(User(id=uid, full_name="Sample", email=f"{uid}@example.org", role=role, password_hash="disabled"))
    session.add(Cohort(id=group, code="Y1", name="Year 1", status="active", term="2026"))
    session.flush()
    session.add(Course(id=course, title="Databases", description="", educator_id=teacher))
    session.flush()
    session.add_all([
        CohortMember(student_id=student, cohort_id=group),
        CohortCourse(course_id=course, cohort_id=group),
        Assignment(id=task, course_id=course, title="Task", description="Question"),
        Module(id=task, course_id=course, title="Task", content="Question", order_index=0, content_type="assignment"),
    ])
    session.commit()
    return student, teacher, admin, group, course, task


def send(session, actor, *items):
    return process_sync_batch(session, actor, SyncBatchRequest(transactions=items)).results


def test_withdrawal_blocks_changes_but_preserves_receipts_and_grading(session):
    student, teacher, _, _, _, task = school(session)
    sid = uuid4()
    originals = [
        {**answer(task, sid, version=0), "schema_version": 4},
        tx("module_progress", task, "COMPLETE_MODULE", isCompleted=True),
        tx("quiz_attempt", task, "SUBMIT_ASSIGNMENT", scorePercentage=75),
    ]
    receipts = send(session, student, *originals)
    assert all(result.status == "accepted" for result in receipts)
    session.exec(select(CohortMember)).one().status = "withdrawn"
    session.commit()
    assert send(session, student, *originals) == receipts
    denied = send(session, student,
                  answer(task, sid, "Edit"), tx("submission", sid, "DELETE", version=1),
                  tx("module", task, "COMPLETE_MODULE", isCompleted=True),
                  tx("module_progress", task, "COMPLETE_MODULE", isCompleted=False),
                  tx("quiz_attempt", task, "SUBMIT_ASSIGNMENT", scorePercentage=100))
    assert all(r.code == "enrollment_required" and not r.retryable for r in denied)
    assert len(session.exec(select(TransactionLog.id)).all()) == len(originals)
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", version=1, grade=0)
    assert send(session, teacher, grade)[0].status == "accepted"
    row = session.get(Submission, sid)
    assert not row.is_deleted and row.content == "Answer A" and row.grade == 0


def test_unlinked_course_cannot_borrow_another_grant_under_legacy_or_new_shapes(session):
    student, owner, _, _, course, _ = school(session)
    other, module = uuid4(), uuid4()
    session.add(Course(id=other, title="Other", description="", educator_id=owner))
    session.flush()
    session.add_all([
        Assignment(id=module, course_id=other, title="Other", description="Review"),
        Module(id=module, course_id=other, title="Other", content="Review", order_index=0, content_type="assignment"),
    ])
    session.commit()
    for schema in range(1, 5):
        item = answer(module, uuid4(), version=0 if schema >= 3 else 1, courseId=str(course))
        result = send(session, student, {**item, "schema_version": schema})[0]
        assert result.code == "enrollment_required" and not result.retryable
    # Another mutation on this ID forces progress through the single-item lookup.
    results = send(session, student,
                   tx("module", module, "UPDATE_MODULE", title="Other"),
                   tx("module_progress", module, "COMPLETE_MODULE", isCompleted=True, courseId=str(course)))
    assert {r.code for r in results} == {"forbidden", "enrollment_required"}
    assert not session.exec(select(TransactionLog.id)).all()


def test_batch_uses_one_access_query_for_fifty_activities(session):
    student, _, _, _, course, task = school(session)
    ids = [task] + [uuid4() for _ in range(49)]
    session.add_all([Module(id=mid, course_id=course, title="Lesson", content="Study",
                            order_index=i, content_type="reading") for i, mid in enumerate(ids[1:], 1)])
    session.commit()
    reads = []

    @sa.event.listens_for(session.get_bind(), "before_cursor_execute")
    def count_reads(conn, cursor, sql, params, context, many):
        if sql.lstrip().startswith("SELECT"):
            reads.append(sql)

    results = send(session, student, *(tx("module_progress", mid, "COMPLETE_MODULE", isCompleted=True) for mid in ids))
    assert all(r.status == "accepted" for r in results)
    assert len(reads) <= 10 and sum("cohortmember" in sql for sql in reads) == 1


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")
def test_submission_waiting_behind_withdrawal_rechecks_membership(pg):
    started = Event()

    @sa.event.listens_for(pg, "before_cursor_execute")
    def observe_shared_lock(conn, cursor, sql, params, context, many):
        if "pg_advisory_xact_lock_shared" in sql:
            started.set()

    with ThreadPoolExecutor(1) as workers, Session(pg) as session:
        student, _, admin, group, _, task = school(session)
        actor = session.get(User, admin)
        edit = CohortChange(cohort_id=group, revision=1, member_ids=[student], member_status="withdrawn")
        token = preview(session, actor, edit)["review_token"]

        def submit():
            with Session(pg) as writer:
                return send(writer, student, answer(task, uuid4()))

        lock_placements(session)
        pending = workers.submit(submit)
        assert started.wait(10)
        apply_change(session, actor, edit, uuid4(), token)
        assert pending.result(timeout=10)[0].code == "enrollment_required"
        assert not session.exec(select(Submission.id)).all()
