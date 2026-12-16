"""Only newly provisioned pilot accounts must replace their temporary password."""

from datetime import timedelta
from uuid import UUID

from sqlmodel import select

from app.core.config import settings
from app.core.security import create_access_token, hash_refresh_token
from app.models import FirstLogin, RefreshToken, User
from app.models.base import get_naive_utc_now


def provision(client, headers):
    response = client.post("/admin/users", headers=headers, json={
        "full_name": "New Student", "email": "new@example.org", "role": "student",
        "mode": "custom", "custom_password": "test-initial",
    })
    assert response.status_code == 201
    return UUID(response.json()["user"]["id"])


def login(client, password, email="new@example.org"):
    return client.post("/auth/login", data={"username": email, "password": password})


def test_first_login_issues_no_credentials_and_consumes_the_challenge_once(
    client, session, admin_token_headers, monkeypatch,
):
    monkeypatch.setattr(settings, "COHORT_MODE", "prepare")
    uid = provision(client, admin_token_headers)
    # A rollback changes new account policy without exposing existing temporary passwords.
    monkeypatch.setattr(settings, "COHORT_MODE", "off")
    assert login(client, "wrong").status_code == 401
    challenge = login(client, "test-initial")
    assert challenge.status_code == 409
    assert challenge.json() == {"detail": "PASSWORD_CHANGE_REQUIRED"}
    assert "set-cookie" not in challenge.headers
    assert not session.exec(select(RefreshToken).where(RefreshToken.user_id == uid)).all()

    # If an older issuer ever supplied credentials they cannot be used for access or rotation.
    token = create_access_token(subject=uid, role="student")
    assert client.get("/auth/me", headers={"Authorization": "Bearer " + token}).status_code == 403
    previous = RefreshToken(user_id=uid, token_hash=hash_refresh_token("previous"),
                            expires_at=get_naive_utc_now() + timedelta(days=1))
    session.add(previous)
    session.commit()
    assert client.post("/auth/refresh", json={"refresh_token": "previous"}).status_code == 401

    body = {"email": "new@example.org", "temporary_password": "test-initial", "new_password": "test-personal"}
    path = "/auth/first-password"
    assert client.post(path, json={**body, "temporary_password": "wrong"}).status_code == 401
    for invalid in ["test-initial", "short", " padded", "padded\u200f", "أ" * 37]:
        error = client.post(path, json={**body, "new_password": invalid})
        assert error.status_code == 422
        assert invalid not in error.text and body["temporary_password"] not in error.text
    missing = client.post(path, json={"temporary_password": body["temporary_password"]})
    assert missing.status_code == 422 and body["temporary_password"] not in missing.text
    assert session.get(FirstLogin, uid)
    completed = client.post(path, json=body)
    assert completed.status_code == 204 and not completed.content
    assert "set-cookie" not in completed.headers
    assert not session.get(FirstLogin, uid)
    assert not session.get(User, uid).must_change_password
    assert previous.is_revoked
    assert login(client, body["temporary_password"]).status_code == 401
    assert client.post(path, json={**body, "temporary_password": "test-personal",
                                  "new_password": "another"}).status_code == 401
    assert login(client, "test-personal").json()["user"]["must_change_password"] is False


def test_import_marks_students_and_educators_and_withholds_used_passwords(
    client, session, admin_token_headers, monkeypatch,
):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")
    csv = (b"full_name,email,role\nFirst Student,student@example.org,student\n"
           b"New Educator,educator@example.org,teacher\nAnother Admin,admin@example.org,admin\n")

    def upload():
        return client.post("/admin/users/bulk-import", headers=admin_token_headers,
                           data={"recovery_key": "42" * 32}, files={"file": ("users.csv", csv, "text/csv")})

    student, educator, admin = upload().json()["created_users"]
    for account in (student, educator):
        assert session.get(FirstLogin, UUID(account["id"]))
        assert login(client, account["temporary_password"], account["email"]).status_code == 409
    assert not session.get(FirstLogin, UUID(admin["id"]))
    assert client.post("/auth/first-password", json={
        "email": educator["email"], "temporary_password": educator["temporary_password"],
        "new_password": "كلمة مرور جديدة",
    }).status_code == 204
    replay = upload().json()["created_users"]
    assert replay[0]["temporary_password"] == student["temporary_password"]
    assert replay[1]["credential_invalidated"] and not replay[1]["temporary_password"]


def test_legacy_reset_flag_does_not_create_a_first_login(client, session, admin_token_headers, monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "off")
    uid = provision(client, admin_token_headers)
    monkeypatch.setattr(settings, "COHORT_MODE", "prepare")
    assert login(client, "test-initial").status_code == 200
    reset = client.post(f"/admin/users/{uid}/reset-password", headers=admin_token_headers, json={"mode": "generate"})
    assert session.get(User, uid).must_change_password and not session.get(FirstLogin, uid)
    assert login(client, reset.json()["temporary_password"]).status_code == 200


def test_suspension_and_reset_keep_first_login_pending(client, session, admin_token_headers, monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "prepare")
    uid = provision(client, admin_token_headers)
    reset = client.post(f"/admin/users/{uid}/reset-password", headers=admin_token_headers, json={"mode": "generate"})
    changed = reset.json()["temporary_password"]
    assert login(client, "test-initial").status_code == 401
    assert login(client, changed).status_code == 409
    assert client.post(f"/admin/users/{uid}/suspend", headers=admin_token_headers).status_code == 200
    assert client.post("/auth/first-password", json={
        "email": "new@example.org", "temporary_password": changed, "new_password": "test-personal",
    }).status_code == 403
    assert session.get(FirstLogin, uid)
