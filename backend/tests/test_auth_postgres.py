"""Session lifecycle and populated upgrades in disposable migrated schemas."""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
import sqlalchemy as sa
from fastapi import Response
from sqlmodel import Session, select

from app.core.config import settings
from app.core.exceptions import AuthenticationError
from app.models import Course, RefreshToken, Submission, User
from app.schemas.auth import UserRegister
from app.services import auth_service
from test_sync_postgres import migrate, pg  # noqa: F401  (shared temporary schema fixture)

pytestmark = pytest.mark.skipif(
    not os.getenv("ASALA_TEST_POSTGRES_URL"),
    reason="Set ASALA_TEST_POSTGRES_URL to an isolated PostgreSQL database",
)


def registration():
    return UserRegister(full_name="Test", email="student@example.org", password="TestPassword123!",
                        requires_guardian_consent=True, guardian_email="parent@example.org")


def test_auth_lifecycle_without_seeding(pg):
    data = registration()
    with Session(pg) as session:
        issued = auth_service.register_new_user(session, data, Response())
        user = session.exec(select(User)).one()
        assert (user.requires_guardian_consent, user.guardian_email) == (True, data.guardian_email)
        auth_service.logout_user(session, issued.refresh_token, Response())
    with Session(pg) as session:
        login = auth_service.authenticate_user(session, data.email, data.password, Response())
        rotated = auth_service.refresh_tokens(session, login.refresh_token, Response())
        auth_service.logout_user(session, rotated.refresh_token, Response())
    with Session(pg) as session:
        rows = session.exec(select(RefreshToken)).all()
        assert len(rows) == 3 and all(row.is_revoked for row in rows)


def test_failed_session_insert_rolls_back_registration_and_rotation(pg):
    def fail_issuance(session, flush_context, instances):
        if any(isinstance(row, RefreshToken) for row in session.new):
            raise RuntimeError("simulated session insert failure")

    for mode in ("register", "refresh"):
        if mode == "refresh":
            with Session(pg) as session:
                issued = auth_service.register_new_user(session, registration(), Response())
        response = Response()
        with Session(pg) as session:
            sa.event.listen(session, "before_flush", fail_issuance)
            with pytest.raises(RuntimeError, match="session insert failure"):
                if mode == "register":
                    auth_service.register_new_user(session, registration(), response)
                else:
                    auth_service.refresh_tokens(session, issued.refresh_token, response)
        assert "set-cookie" not in response.headers
        with Session(pg) as session:
            if mode == "register":
                assert not session.exec(select(User)).all()
            else:
                assert not session.exec(select(RefreshToken)).one().is_revoked


def test_simultaneous_refresh_has_one_successor(pg):
    with Session(pg) as session:
        initial = auth_service.register_new_user(session, registration(), Response())
    ready = Barrier(2)

    def rotate():
        with Session(pg) as session:
            session.connection()
            ready.wait(timeout=10)
            try:
                auth_service.refresh_tokens(session, initial.refresh_token, Response())
                return True
            except AuthenticationError:
                return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(rotate) for _ in range(2)]
        assert sorted(f.result(timeout=15) for f in futures) == [False, True]
    with Session(pg) as session:
        assert sorted(session.exec(select(RefreshToken.is_revoked)).all()) == [False, True]


@pytest.mark.parametrize("pg", ["j8e49fa1234b"], indirect=True)
def test_adopts_existing_refresh_sessions(pg, monkeypatch):
    # Older seeded databases already have the table and a redundant unique constraint.
    RefreshToken.__table__.create(pg)
    with pg.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE refreshtoken ADD UNIQUE (token_hash)")
    with Session(pg) as session:
        original = auth_service.register_new_user(session, registration(), Response())
        original_id = session.exec(select(RefreshToken.id)).one()
    monkeypatch.setattr(settings, "DATABASE_URL", settings.DATABASE_URL.replace("postgresql://", "postgres://", 1))
    migrate("head")
    with Session(pg) as session:
        assert session.exec(select(RefreshToken.id)).one() == original_id
        auth_service.refresh_tokens(session, original.refresh_token, Response())


@pytest.mark.parametrize("pg", ["d2e83f45678b"], indirect=True)
def test_legacy_upgrade_keeps_course_and_submission(pg):
    ids = {name: uuid4() for name in ("owner", "student", "course", "assignment", "submission")}
    with pg.begin() as conn:
        conn.execute(sa.text("""
            INSERT INTO "user" (id, full_name, email, password_hash, role, preferred_language, created_at, updated_at)
            VALUES (:owner, 'Owner', 'owner@example.org', 'disabled', 'educator', 'en', now(), now()),
                   (:student, 'Student', 'student@example.org', 'disabled', 'student', 'en', now(), now())
        """), ids)
        conn.execute(sa.text("""
            INSERT INTO course (id, educator_id, title, description, created_at, updated_at)
            VALUES (:course, :owner, 'Existing course', '', now(), now())
        """), ids)
        conn.execute(sa.text("""
            INSERT INTO assignment (id, course_id, title, description, due_date, created_at, updated_at)
            VALUES (:assignment, :course, 'Work', '', now(), now(), now())
        """), ids)
        conn.execute(sa.text("""
            INSERT INTO submission (id, assignment_id, student_id, content, submitted_at, sync_status, created_at, updated_at)
            VALUES (:submission, :assignment, :student, 'Student answer', now(), 'synced', now(), now())
        """), ids)

    migrate("head")
    with Session(pg) as session:
        course = session.get(Course, ids["course"])
        submission = session.get(Submission, ids["submission"])
        assert (course.title, course.version, course.is_deleted) == ("Existing course", 1, False)
        assert (submission.content, submission.version, submission.is_deleted) == ("Student answer", 1, False)
    for table in ("course", "submission"):
        columns = {c["name"]: c for c in sa.inspect(pg).get_columns(table)}
        for field in ("version", "is_deleted"):
            assert columns[field]["default"] is None and not columns[field]["nullable"]


@pytest.mark.parametrize("pg", ["j8e49fa1234b", "l0a61bc3456d"], indirect=True)
@pytest.mark.parametrize("change", ["token_hash TYPE varchar(32)", "expires_at TYPE timestamptz"])
def test_refuses_incompatible_session_storage(pg, change):
    RefreshToken.__table__.create(pg, checkfirst=True)
    with pg.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE refreshtoken ALTER COLUMN " + change)
    with pytest.raises(RuntimeError, match="Incompatible refreshtoken"):
        migrate("head")


@pytest.mark.parametrize("pg", ["n4ea50f78901"], indirect=True)
@pytest.mark.parametrize("ddl", [
    "ALTER TABLE refreshtoken ADD UNIQUE (user_id)",
    "CREATE UNIQUE INDEX legacy_single ON refreshtoken (user_id)",
])
def test_refuses_single_session_constraint(pg, ddl):
    with pg.begin() as conn:
        conn.exec_driver_sql(ddl)
    with pytest.raises(RuntimeError, match="Incompatible refreshtoken uniqueness"):
        migrate("head")
