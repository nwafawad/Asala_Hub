"""Recover a lost import response without storing its key or plaintext credentials."""
from __future__ import annotations

import base64
from datetime import timedelta
import hashlib
import re
import uuid

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select, update

from app.core.exceptions import DomainException, ResourceConflictError
from app.models.audit import AdminActionType, AdminAuditEvent, ImportReceipt
from app.models.user import User
from app.models.base import get_naive_utc_now
from app.schemas.admin import BulkUserImportResponse

RECOVERY_WINDOW = timedelta(minutes=15)


def _cipher(key: str) -> Fernet:
    return Fernet(base64.urlsafe_b64encode(bytes.fromhex(key)))


def claim_receipt(
    session: Session, actor_id: uuid.UUID, csv_bytes: bytes, key: str | None,
) -> tuple[ImportReceipt, BulkUserImportResponse | None]:
    if key is not None and not re.fullmatch(r"[0-9a-f]{64}", key):
        raise DomainException("Invalid import recovery key", status_code=422)

    # Keep the ID after removing expired ciphertext so retries cannot create
    # another batch. The first write also starts the outer SQLite transaction.
    session.exec(update(ImportReceipt).where(
        col(ImportReceipt.updated_at) <= get_naive_utc_now() - RECOVERY_WINDOW,
        col(ImportReceipt.encrypted_result).is_not(None),
    ).values(encrypted_result=None))
    job_id = uuid.UUID(bytes=hashlib.sha256(bytes.fromhex(key)).digest()[:16]) if key else uuid.uuid4()
    digest = hashlib.sha256(csv_bytes).hexdigest()
    receipt = ImportReceipt(id=job_id, actor_id=actor_id, file_digest=digest)
    try:
        # The primary key serializes simultaneous retries. Only a committed
        # import can become visible to a second request.
        with session.begin_nested():
            session.add(receipt)
            session.flush()
    except IntegrityError:
        original = session.get(ImportReceipt, job_id)
        if not original or not key:
            raise
        if original.actor_id != actor_id or original.file_digest != digest:
            raise ResourceConflictError("Import does not match the original request") from None
        try:
            if not original.encrypted_result or original.updated_at <= get_naive_utc_now() - RECOVERY_WINDOW:
                raise InvalidToken
            clear = _cipher(key).decrypt(original.encrypted_result, ttl=int(RECOVERY_WINDOW.total_seconds()))
        except InvalidToken:
            raise DomainException("Result expired. Review the directory and reset missing credentials.", 410) from None
        result = _redact_obsolete(session, BulkUserImportResponse.model_validate_json(clear))
        session.commit()
        return original, result
    return receipt, None


def _redact_obsolete(
    session: Session, result: BulkUserImportResponse,
) -> BulkUserImportResponse:
    """Withhold temporary passwords that a reset or password change has replaced.

    Only the replayed response changes. The stored account state, including any
    reset, is never modified, and credentials are never logged.
    """
    ids = [item.id for item in result.created_users]
    obsolete: set[uuid.UUID] = set()
    for offset in range(0, len(ids), 500):
        chunk = ids[offset:offset + 500]
        # These user IDs were created by this import. Any reset supersedes it.
        obsolete.update(session.exec(select(col(AdminAuditEvent.target_user_id)).where(
            col(AdminAuditEvent.target_user_id).in_(chunk),
            AdminAuditEvent.action_type == AdminActionType.password_reset,
        )).all())
        # The user changed it, or the account no longer exists.
        still_temporary = set(session.exec(select(User.id).where(
            col(User.id).in_(chunk), col(User.must_change_password).is_(True),
        )).all())
        obsolete.update(uid for uid in chunk if uid not in still_temporary)
    if not obsolete:
        return result
    for item in result.created_users:
        if item.id in obsolete:
            item.temporary_password = ""
            item.credential_invalidated = True
    result.message += (
        f" {len(obsolete)} temporary password(s) were replaced after this import and are withheld."
        " Reset those accounts again if the user cannot sign in."
    )
    return result


def seal_result(receipt: ImportReceipt, result: BulkUserImportResponse, key: str | None) -> None:
    if key:
        receipt.encrypted_result = _cipher(key).encrypt(result.model_dump_json().encode())
