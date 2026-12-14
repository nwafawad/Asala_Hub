"""Retry, authorization and expiry of recoverable admin imports."""
from datetime import timedelta
import secrets
from uuid import UUID

from sqlmodel import select

from app.core.security import create_access_token, verify_password
from app.models import User, UserRole, get_naive_utc_now
from app.models.audit import AdminAuditEvent, ImportReceipt


def test_retry_replays_only_to_requesting_admin(
    client, session, admin_token_headers, student_token_headers,
):
    key = secrets.token_hex(32)
    data = b"full_name,email\nValid User,good@example.org\nInvalid\x00 Name,broken@example.org\n"

    def send(headers, body=data, secret=key):
        return client.post(
            "/admin/users/bulk-import", headers=headers,
            data={"recovery_key": secret}, files={"file": ("import.csv", body, "text/csv")},
        )

    first = send(admin_token_headers)
    assert first.status_code == 200 and "no-store" in first.headers["Cache-Control"]
    result = first.json()
    assert (result["success_count"], result["skipped_count"]) == (1, 1)
    assert result["errors"][0]["row_number"] == 2
    user = result["created_users"][0]
    password = user["temporary_password"]
    assert verify_password(password, session.get(User, UUID(user["id"])).password_hash)

    assert send(admin_token_headers).json() == result
    assert send(student_token_headers).status_code == 403
    second_admin = User(full_name="Second Admin", role=UserRole.admin,
                        email="admin2@example.org", password_hash="disabled")
    session.add(second_admin)
    session.commit()
    token = create_access_token(second_admin.id, second_admin.role)
    assert send({"Authorization": f"Bearer {token}"}).status_code == 409
    assert send(admin_token_headers, data + b"Extra,extra@example.org\n").status_code == 409
    assert send(admin_token_headers, secret="invalid").status_code == 422

    audit = session.exec(select(AdminAuditEvent)).one()
    receipt = session.exec(select(ImportReceipt)).one()
    assert str(receipt.id) == result["import_id"]
    assert result["import_id"] in audit.metadata_json
    for secret in (key, password):
        assert secret not in audit.metadata_json
        assert secret.encode() not in receipt.encrypted_result

    # Expiry denies access even if the key is still in the browser.
    receipt.updated_at = get_naive_utc_now() - timedelta(minutes=16)
    session.commit()
    assert send(admin_token_headers).status_code == 410
    # A new request has no access to old credentials and prunes old ciphertext.
    assert send(admin_token_headers, secret=secrets.token_hex(32)).json()["created_users"] == []
    session.refresh(receipt)
    assert receipt.encrypted_result is None
