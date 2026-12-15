"""Opt-in PostgreSQL checks. Only a new randomly named schema is used."""

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier, Event
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlmodel import Session

from app.core.config import settings
from app.models import Assignment, Course, Module, User, UserRole, Submission, TransactionLog, get_naive_utc_now
from app.schemas.sync import SyncBatchRequest
from app.services.sync_service import ServerSequenceGenerator, process_sync_batch
from test_sync_integrity import answer, tx

pytestmark = pytest.mark.skipif(not os.environ.get("ASALA_TEST_POSTGRES_URL"),
                                reason="Set ASALA_TEST_POSTGRES_URL to an isolated PostgreSQL database")


def migrate(revision):
    root = Path(__file__).resolve().parents[1]
    cfg = Config(str(root / "alembic.ini"))
    cfg.set_main_option("script_location", str(root / "alembic"))
    command.upgrade(cfg, revision)


@pytest.fixture
def pg(monkeypatch, request):
    url = sa.engine.make_url(os.environ["ASALA_TEST_POSTGRES_URL"])
    base = sa.create_engine(url)
    schema = "asala_test_" + uuid4().hex
    with base.begin() as conn:
        conn.execute(sa.schema.CreateSchema(schema))
    scoped = url.update_query_dict({"options": "-csearch_path=" + schema})
    engine = sa.create_engine(scoped)
    try:
        monkeypatch.setattr(settings, "DATABASE_URL", scoped.render_as_string(hide_password=False))
        migrate(getattr(request, "param", "head"))
        yield engine
    finally:
        engine.dispose()
        with base.begin() as conn:
            conn.execute(sa.schema.DropSchema(schema, cascade=True))
        base.dispose()


def apply(engine, who, *items):
    with Session(engine) as session:
        return process_sync_batch(session, who, SyncBatchRequest(transactions=items))


@pytest.mark.parametrize("edit_first", [False, True])
def test_migrated_assignment_replay_and_grading_lock(pg, edit_first):
    educator, a, b, course, mid, sid = (uuid4() for _ in range(6))
    with Session(pg) as session:
        for actor in (educator, a, b):
            session.add(User(id=actor, full_name="Test", email=f"{actor}@example.org",
                             role=UserRole.educator if actor == educator else UserRole.student,
                             password_hash="disabled"))
        session.commit()
    assert apply(pg, educator,
                 tx("course", course, "UPDATE_COURSE", title="Course"),
                 tx("assignment", mid, "CREATE_ASSIGNMENT", title="Work", courseId=str(course))).synced_count == 2
    batch = [answer(mid, sid), tx("quiz_attempt", mid, "SUBMIT_ASSIGNMENT", scorePercentage=75)]
    barrier = Barrier(2)

    def submit():
        barrier.wait(5)
        return apply(pg, a, *batch)

    with ThreadPoolExecutor(2) as pool:
        one, two = pool.submit(submit), pool.submit(submit)
        first = one.result()
        assert two.result() == first
    assert first.synced_count == 2 and apply(pg, a, *batch) == first
    assert apply(pg, b, answer(mid, uuid4(), "Other student")).synced_count == 1

    # Force each writer to wait behind the other in separate test cases.
    locked, resume, attempted = Event(), Event(), Event()

    @sa.event.listens_for(pg, "after_cursor_execute")
    def pause_first(conn, cursor, sql, params, context, many):
        if "FROM submission" in sql and "FOR UPDATE" in sql and not locked.is_set():
            locked.set()
            assert resume.wait(10)

    @sa.event.listens_for(pg, "before_cursor_execute")
    def watch_second(conn, cursor, sql, params, context, many):
        if locked.is_set() and "FROM submission" in sql and "FOR UPDATE" in sql:
            attempted.set()

    grade = (educator, tx("submission", sid, "GRADE_ASSIGNMENT", grade=95, version=1))
    edit = (a, answer(mid, sid, "New draft"))
    with ThreadPoolExecutor(2) as pool:
        winner = pool.submit(apply, pg, *(edit if edit_first else grade))
        try:
            assert locked.wait(5)
            waiter = pool.submit(apply, pg, *(grade if edit_first else edit))
            assert attempted.wait(5)
        finally:
            resume.set()
        assert winner.result().synced_count == 1
        assert waiter.result().results[0].code == ("stale_grade" if edit_first else "graded")
    with Session(pg) as session:
        row = session.get(Submission, sid)
        expected = ("New draft", None, "synced") if edit_first else ("Answer A", 95, "conflict")
        assert (row.content, row.grade, row.sync_status.value) == expected
        assert session.scalar(sa.select(sa.func.count()).select_from(Submission)) == 2
        assert session.scalar(sa.select(sa.func.count()).select_from(TransactionLog)) == 6


def test_parallel_sequence_allocation(pg):
    barrier = Barrier(8)

    def allocate(_):
        with Session(pg) as session:
            session.connection()
            barrier.wait(10)
            values = []
            for _ in range(160):
                seq = ServerSequenceGenerator(session, 50)
                values.extend(seq.next() for _ in range(50))
            return values

    with ThreadPoolExecutor(8) as pool:
        ids = [i for block in pool.map(allocate, range(8)) for i in block]
    assert len(ids) == len(set(ids)) == 64000


@pytest.mark.parametrize("pg", ["h6c27d89012f"], indirect=True)
def test_migration_refuses_duplicates_and_preserves_existing_work(pg):
    educator, course, mid, first, second = (uuid4() for _ in range(5))
    with Session(pg) as session:
        session.add(User(id=educator, full_name="Test", email="test@example.org",
                         role=UserRole.educator, password_hash="disabled"))
        session.flush()
        session.add(Course(id=course, educator_id=educator, title="Course", description=""))
        session.flush()
        # Use the historical table, before assessment_generation existed.
        old_modules = sa.Table("module", sa.MetaData(), autoload_with=pg)
        now = get_naive_utc_now()
        session.execute(old_modules.insert().values(
            id=mid, course_id=course, title="Existing", content="Instructions",
            content_type="assignment", order_index=1, created_at=now, updated_at=now,
        ))
        session.commit()
    logs = sa.Table("transactionlog", sa.MetaData(), autoload_with=pg)
    now = get_naive_utc_now()
    with pg.begin() as conn:
        conn.execute(logs.insert(), [
            dict(id=tid, user_id=educator, entity_id=mid, entity_type="assignment", action="UPDATE",
                 payload={}, schema_version=1, client_timestamp=now, created_at=now, updated_at=now,
                 server_received_at=now, server_sequence=900) for tid in (first, second)
        ])
    with pytest.raises(RuntimeError, match="duplicate transactionlog"):
        migrate("head")
    with pg.begin() as conn:
        assert conn.scalar(sa.select(sa.func.count()).select_from(logs)) == 2
        conn.execute(logs.update().where(logs.c.id == second).values(server_sequence=901))
    migrate("head")
    with Session(pg) as session:
        assert session.get(Module, mid).assessment_generation == 0
        mirror = session.get(Assignment, mid)
        assert (mirror.course_id, mirror.title, mirror.due_date) == (course, "Existing", None)
        assert session.get(TransactionLog, first).server_sequence == 900
        assert session.get(TransactionLog, second).server_sequence == 901
        assert ServerSequenceGenerator(session).next() > 901


def test_two_devices_create_only_and_replay(pg):
    """Two devices can independently submit the first draft before a row exists."""
    educator, student, cid, aid, sid = (uuid4() for _ in range(5))
    with Session(pg) as session:
        for uid, role in ((educator, UserRole.educator), (student, UserRole.student)):
            session.add(User(id=uid, full_name="Test", email=f"{uid}@example.org",
                             role=role, password_hash="disabled"))
        session.commit()
    assert apply(pg, educator,
                 tx("course", cid, "UPDATE_COURSE", title="Course"),
                 tx("assignment", aid, "CREATE_ASSIGNMENT", courseId=str(cid), title="Work")).synced_count == 2

    barrier = Barrier(2)

    def submit(text):
        event = {**answer(aid, sid, text, version=0), "schema_version": 3}
        barrier.wait(5)
        result = apply(pg, student, event)
        assert apply(pg, student, event) == result
        return text, result.results[0]

    with ThreadPoolExecutor(2) as pool:
        outcomes = list(pool.map(submit, ["First", "Second"]))
    assert sorted(r.status for _, r in outcomes) == ["accepted", "rejected"]
    accepted = next(text for text, r in outcomes if r.status == "accepted")
    rejected, receipt = next((text, r) for text, r in outcomes if r.status == "rejected")
    assert receipt.code == "version_conflict" and receipt.server_content == accepted
    with Session(pg) as session:
        row = session.get(Submission, sid)
        assert row.version == 1 and row.content == accepted
        assert row.conflict_payload["content"] == rejected


def test_migrated_indexes_match_declared_access_paths(pg):
    inspector = sa.inspect(pg)
    for table in ("course", "module", "assignment", "submission", "transactionlog", "user"):
        indexes = {i["name"]: i["column_names"] for i in inspector.get_indexes(table)}
        assert f"ix_{table}_id" not in indexes
        assert inspector.get_pk_constraint(table)["constrained_columns"] == ["id"]
        if table == "course":
            assert indexes["idx_course_active_created"] == ["is_deleted", "created_at"]
        elif table == "assignment":
            assert indexes["idx_assignment_course_due"] == ["course_id", "due_date"]
        elif table == "submission":
            assert list(indexes.values()).count(["assignment_id", "student_id"]) == 1
            assert indexes["uq_submission_assignment_student"] == ["assignment_id", "student_id"]
