"""Recover a lost import response without storing its key or plaintext credentials."""
from __future__ import annotations

import base64
from datetime import timedelta
import hashlib
import re
import uuid

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, update

from app.core.exceptions import DomainException, ResourceConflictError
from app.models.audit import ImportReceipt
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
        result = BulkUserImportResponse.model_validate_json(clear)
        session.commit()
        return original, result
    return receipt, None


def seal_result(receipt: ImportReceipt, result: BulkUserImportResponse, key: str | None) -> None:
    if key:
        receipt.encrypted_result = _cipher(key).encrypt(result.model_dump_json().encode())
