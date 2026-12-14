"""Import replay after a reset, seeder collisions and same-worker polling reads."""
import secrets
from uuid import UUID

import pytest
from sqlmodel import select

from app.core.security import verify_password
from app.models import User, UserRole
from app.scripts import seed_admin
from app.services import admin_accounts


def import_once(session, admin, key):
    body = b"full_name,email\nNew Student,newstudent@example.org\n"
    return body, admin_accounts.bulk_import_users_by_admin(session, body, admin, key)


def test_replay_withholds_password_replaced_by_reset(session, test_admin):
    key = secrets.token_hex(32)
    body, first = import_once(session, test_admin, key)
    item = first.created_users[0]
    old = item.temporary_password
    assert admin_accounts.reset_user_password(session, item.id, test_admin)[0]
    reset_hash = session.get(User, item.id).password_hash

    replay = admin_accounts.bulk_import_users_by_admin(session, body, test_admin, key)

    row = replay.created_users[0]
    assert row.id == item.id and row.temporary_password == "" and row.credential_invalidated
    assert "withheld" in replay.message
    session.expire_all()
    user = session.get(User, item.id)
    assert user.password_hash == reset_hash and not verify_password(old, user.password_hash)


def test_replay_keeps_unchanged_credentials(session, test_admin):
    key = secrets.token_hex(32)
    body, first = import_once(session, test_admin, key)
    replay = admin_accounts.bulk_import_users_by_admin(session, body, test_admin, key)
    assert replay.created_users[0].temporary_password == first.created_users[0].temporary_password
    assert not replay.created_users[0].credential_invalidated


def test_replay_withholds_password_changed_by_user(session, test_admin):
    key = secrets.token_hex(32)
    body, first = import_once(session, test_admin, key)
    user = session.get(User, first.created_users[0].id)
    from app.crud.user import update_user_password
    update_user_password(session, user, secrets.token_hex(16))
    replay = admin_accounts.bulk_import_users_by_admin(session, body, test_admin, key)
    assert replay.created_users[0].temporary_password == ""


def test_seeder_refuses_nonadmin_email_without_promotion(session, monkeypatch):
    monkeypatch.setattr(seed_admin, "engine", session.get_bind())
    monkeypatch.setenv("ADMIN_EMAIL", "learner@example.org")
    monkeypatch.setenv("ADMIN_PASSWORD", secrets.token_hex(16))
    learner = User(role=UserRole.student, full_name="Learner",
                   email="learner@example.org", password_hash="disabled")
    session.add(learner)
    session.commit()
    learner_id = learner.id

    with pytest.raises(RuntimeError, match="distinct administrator"):
        seed_admin.seed_admin_and_users()

    session.expire_all()
    assert session.get(User, learner_id).role == UserRole.student
    assert session.exec(select(User).where(User.role == UserRole.admin)).first() is None


def test_seeder_is_idempotent_for_existing_admin(session, monkeypatch):
    monkeypatch.setattr(seed_admin, "engine", session.get_bind())
    monkeypatch.setenv("ADMIN_EMAIL", "root@example.org")
    monkeypatch.setenv("ADMIN_PASSWORD", secrets.token_hex(16))
    seed_admin.seed_admin_and_users()
    seed_admin.seed_admin_and_users()
    assert len(session.exec(select(User).where(User.role == UserRole.admin)).all()) == 1


def test_polling_reads_release_transaction_and_keep_guards(
    client, session, student_token_headers, admin_token_headers, test_student, monkeypatch,
):
    from app.routers import assignments

    states = []
    original = assignments.submission_reads.submission_metadata

    def spy(db, user, skip):
        rows = original(db, user, skip)
        states.append(db.in_transaction())
        return rows

    monkeypatch.setattr(assignments.submission_reads, "submission_metadata", spy)
    path = "/assignments/my-submissions/metadata"
    assert client.get(path, headers=student_token_headers).status_code == 200
    assert not session.in_transaction()
    assert states == [True]  # the read ran inside the same session
    assert client.get(path).status_code == 401
    assert client.get(path, headers=admin_token_headers).status_code == 403
    wrong = {**student_token_headers, "X-Asala-Actor": str(UUID(int=1))}
    assert client.get(path, headers=wrong).status_code == 403
    assert states == [True]  # rejected requests never reach the read
