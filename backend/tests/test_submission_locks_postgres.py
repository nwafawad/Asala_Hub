"""Check parent-first locking with a concurrent grading and authoring batch."""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlmodel import Session

from app.models import Submission, User, UserRole
from app.schemas.sync import SyncBatchRequest
from app.services.sync_service import process_sync_batch
from test_submission_revisions import v3
from test_sync_integrity import tx
from test_sync_postgres import apply, pg  # noqa: F401 (shared isolated schema fixture)


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Requires isolated PostgreSQL")
@pytest.mark.parametrize("action", ["edit", "delete", "grade"])
def test_assignment_change_and_grade_while_another_writer_waits(pg, action):
    educator, student, cid, aid, sid = (uuid4() for _ in range(5))
    with Session(pg) as session:
        for uid, role in ((educator, UserRole.educator), (student, UserRole.student)):
            session.add(User(id=uid, full_name="Test", email=f"{uid}@example.org",
                             role=role, password_hash="disabled"))
        session.commit()
    assert apply(pg, educator,
                 tx("course", cid, "UPDATE_COURSE", title="Course"),
                 tx("assignment", aid, "CREATE_ASSIGNMENT", courseId=str(cid), title="Work")).synced_count == 2
    assert apply(pg, student, v3(aid, sid, "Original")).synced_count == 1

    # Pause after the teacher's assignment UPDATE. A concurrent writer must
    # block on its shared parent lock *before* taking the submission lock.
    updated, waiting, resume = Event(), Event(), Event()
    order = []

    @sa.event.listens_for(pg, "after_cursor_execute")
    def hold_assignment(conn, cursor, sql, params, context, many):
        if sql.startswith("UPDATE assignment SET"):
            updated.set()
            assert resume.wait(10)

    @sa.event.listens_for(pg, "before_cursor_execute")
    def watch_locks(conn, cursor, sql, params, context, many):
        if updated.is_set() and not resume.is_set():
            if "FROM course" in sql and "FOR SHARE" in sql:
                order.append("course")
            if "FROM submission" in sql and "FOR UPDATE" in sql:
                order.append("submission")
            if "FROM assignment" in sql and "FOR SHARE" in sql:
                order.append("assignment")
                waiting.set()

    competing = {
        "edit": (student, v3(aid, sid, "New", version=1), "graded"),
        "delete": (student, tx("submission", sid, "DELETE"), "graded"),
        "grade": (educator, tx("submission", sid, "GRADE_ASSIGNMENT", grade=60, version=1), "stale_grade"),
    }
    actor, mutation, expected = competing[action]
    with ThreadPoolExecutor(2) as pool:
        teacher = pool.submit(
            apply, pg, educator,
            tx("assignment", aid, "UPDATE_ASSIGNMENT", courseId=str(cid), title="Updated"),
            tx("submission", sid, "GRADE_ASSIGNMENT", grade=95, version=1),
        )
        try:
            assert updated.wait(5)
            waiter = pool.submit(apply, pg, actor, mutation)
            assert waiting.wait(5)
            assert order == ["course", "assignment"]
        finally:
            resume.set()
        assert teacher.result(timeout=10).synced_count == 2
        assert waiter.result(timeout=10).results[0].code == expected
    with Session(pg) as session:
        row = session.get(Submission, sid)
        assert (row.content, row.grade, row.is_deleted) == ("Original", 95, False)


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Requires isolated PostgreSQL")
@pytest.mark.parametrize("course_first", [True, False])
def test_overlapping_educator_batches_lock_parents_first(pg, course_first):
    educator, student, cid, aid, sid = (uuid4() for _ in range(5))
    with Session(pg) as session:
        for uid, role in ((educator, UserRole.educator), (student, UserRole.student)):
            session.add(User(id=uid, full_name="Test", email=f"{uid}@example.org",
                             role=role, password_hash="disabled"))
        session.commit()
    assert apply(pg, educator,
                 tx("course", cid, "UPDATE_COURSE", title="Course"),
                 tx("assignment", aid, "CREATE_ASSIGNMENT", courseId=str(cid), title="Work")).synced_count == 2
    assert apply(pg, student, v3(aid, sid, "Original")).synced_count == 1
    course_batch = [tx("course", cid, "UPDATE_COURSE", title="B"),
                    tx("assignment", aid, "UPDATE_ASSIGNMENT", title="B", courseId=str(cid))]
    grade_batch = [tx("assignment", aid, "UPDATE_ASSIGNMENT", title="A", courseId=str(cid)),
                   tx("submission", sid, "GRADE_ASSIGNMENT", grade=95, version=1)]
    first, second = (course_batch, grade_batch) if course_first else (grade_batch, course_batch)
    # Simulate a failure after the writes but before the database commit. The
    # same transaction IDs must still apply in the concurrent retry below.
    with Session(pg) as aborted:
        @sa.event.listens_for(aborted, "before_commit")
        def fail_commit(session):
            if not session.in_nested_transaction():
                raise RuntimeError("forced rollback")

        with pytest.raises(RuntimeError, match="forced rollback"):
            process_sync_batch(aborted, educator, SyncBatchRequest(transactions=first))
        aborted.rollback()
    paused, waiting, resume = Event(), Event(), Event()

    @sa.event.listens_for(pg, "after_cursor_execute")
    def pause_first_write(conn, cursor, sql, params, context, many):
        if not paused.is_set() and sql.startswith(("UPDATE course SET", "UPDATE assignment SET")):
            paused.set()
            assert resume.wait(10)

    @sa.event.listens_for(pg, "before_cursor_execute")
    def watch_parent_lock(conn, cursor, sql, params, context, many):
        if paused.is_set() and "FROM course" in sql and "FOR " in sql:
            waiting.set()

    with ThreadPoolExecutor(2) as pool:
        one = pool.submit(apply, pg, educator, *first)
        try:
            assert paused.wait(5)
            two = pool.submit(apply, pg, educator, *second)
            assert waiting.wait(5)
        finally:
            resume.set()
        for future, items in ((one, first), (two, second)):
            result = future.result(timeout=10)
            assert result.synced_count == 2
            assert apply(pg, educator, *items) == result
    with Session(pg) as session:
        assert session.get(Submission, sid).grade == 95
