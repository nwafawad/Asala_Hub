"""Account operations commit writes and their audit events together."""
from __future__ import annotations

import csv
import io
import secrets
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, func, select, update

from app.core.config import settings
from app.core.exceptions import DomainException, ResourceConflictError
from app.core.security import get_password_hash
from app.crud.admin import create_audit_event
from app.models import AccountStatus, FirstLogin, RefreshToken, Submission, SyncStatus, User, UserRole
from app.models.audit import AdminActionType
from app.models.base import get_naive_utc_now
from app.schemas.admin import (
    AdminUserCreatePayload, AdminUserCreateResponse, AdminUserRead,
    BulkUserCreatedItem, BulkUserImportError, BulkUserImportResponse,
)
from app.schemas.auth import check_login_password
from app.services.import_recovery import claim_receipt, seal_result


# Limit the aggregate hashing load per process, even during concurrent uploads.
# Only independent bcrypt operations run on these threads. The session remains
# on the request thread.
_import_pool = ThreadPoolExecutor(max_workers=5, thread_name_prefix="import-bcrypt")


def _account(payload: AdminUserCreatePayload) -> tuple[User, str]:
    password = payload.custom_password if payload.mode == "custom" else secrets.token_urlsafe(10)
    if len(payload.full_name.strip()) < 2:
        raise DomainException("Enter a full name", status_code=422)
    if not password:
        raise DomainException("Custom password required", status_code=422)
    return User(full_name=payload.full_name.strip(), email=payload.email.lower(), role=payload.role,
                password_hash=get_password_hash(password), must_change_password=True,
                preferred_language=payload.preferred_language or "en"), password


def _store_new_account(session: Session, user: User, password: str) -> None:
    require_change = settings.COHORT_MODE in ("prepare", "enforce") and user.role in (
        UserRole.student, UserRole.educator
    )
    if require_change:
        check_login_password(password)
    session.add(user)
    session.flush()
    if require_change:
        session.add(FirstLogin(user_id=user.id))


def _duplicate_email(exc: IntegrityError) -> bool:
    constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
    return constraint in {"ix_user_email", "user_email_key"} or "UNIQUE constraint failed: user.email" in str(exc.orig)


def create_user_by_admin(session: Session, payload: AdminUserCreatePayload,
                         admin_user: User) -> AdminUserCreateResponse:
    email = payload.email.lower()
    if session.exec(select(User.id).where(func.lower(User.email) == email)).first():
        raise ResourceConflictError("An account with that email already exists.")
    user, password = _account(payload)
    try:
        _store_new_account(session, user, password)
        create_audit_event(session, admin_user.id, AdminActionType.account_created, user.id,
                           {"created_email": email, "assigned_role": user.role.value,
                            "creation_mode": payload.mode}, commit=False)
        result = AdminUserCreateResponse(user=AdminUserRead.model_validate(user),
                                         temporary_password=password,
                                         message=f"Successfully created {user.role.value} account for {user.full_name}.")
        session.commit()
        return result
    except IntegrityError as exc:
        session.rollback()
        if _duplicate_email(exc):
            raise ResourceConflictError("An account with that email already exists.") from exc
        raise


def bulk_import_users_by_admin(
    session: Session, csv_bytes: bytes, admin_user: User, recovery_key: Optional[str] = None,
) -> BulkUserImportResponse:
    """Validate rows, batch email lookup and audit all successful inserts together."""
    errors = []
    created = []
    candidates = []
    seen = set()
    total = 0
    try:
        reader = csv.DictReader(io.StringIO(csv_bytes.decode("utf-8-sig")), strict=True)
        fields = [name.strip().lower() for name in reader.fieldnames or []]
        if not {"full_name", "email"}.issubset(fields) or len(set(fields)) != len(fields):
            raise DomainException("CSV requires unique full_name and email headers", status_code=422)
        reader.fieldnames = fields
        for total, row in enumerate(reader, start=1):
            email = (row.get("email") or "").strip().lower()
            role = (row.get("role") or "student").strip().lower()
            language = (row.get("preferred_language") or row.get("language") or "en").strip().lower()
            try:
                if None in row or language not in {"en", "ar"} or any("\x00" in (v or "") for v in row.values()):
                    raise ValueError
                payload = AdminUserCreatePayload(
                    full_name=(row.get("full_name") or "").strip(), email=email,
                    role={"teacher": "educator", "administrator": "admin"}.get(role, role),
                    preferred_language=language,
                )
            except ValueError:
                errors.append(BulkUserImportError(row_number=total, email=email or None, reason="Invalid account fields"))
                continue
            email = payload.email.lower()
            if email in seen:
                errors.append(BulkUserImportError(row_number=total, email=email, reason="Account already exists in CSV"))
                continue
            seen.add(email)
            candidates.append((total, payload))
    except (csv.Error, UnicodeDecodeError) as exc:
        raise DomainException("Expected a valid UTF-8 CSV file", status_code=422) from exc

    receipt, replay = claim_receipt(session, admin_user.id, csv_bytes, recovery_key)
    if replay is not None:
        return replay

    emails = sorted(seen)
    existing = set()
    for offset in range(0, len(emails), 500):
        existing.update(session.exec(select(func.lower(User.email)).where(
            func.lower(User.email).in_(emails[offset:offset + 500]))).all())
    # Acquire unique email locks in the same order across overlapping files.
    pending = []
    for number, payload in candidates:
        if payload.email.lower() in existing:
            errors.append(BulkUserImportError(row_number=number, email=payload.email, reason="Account already exists"))
        else:
            pending.append((number, payload))
    pending.sort(key=lambda item: item[1].email)
    accounts = _import_pool.map(_account, (payload for _, payload in pending))
    for (number, _), (user, password) in zip(pending, accounts):
        try:
            with session.begin_nested():
                _store_new_account(session, user, password)
        except IntegrityError as exc:
            if not _duplicate_email(exc):
                raise
            errors.append(BulkUserImportError(row_number=number, email=user.email, reason="Account already exists"))
        else:
            created.append((number, BulkUserCreatedItem(id=user.id, full_name=user.full_name, email=user.email,
                                                       role=user.role, temporary_password=password)))
    if created:
        create_audit_event(session, admin_user.id, AdminActionType.bulk_accounts_created,
                           metadata_dict={"import_id": str(receipt.id), "total_rows": total, "success_count": len(created),
                                          "skipped_count": len(errors)}, commit=False)
    result = BulkUserImportResponse(import_id=receipt.id, total_rows=total, success_count=len(created),
                                    skipped_count=len(errors), created_users=[item for _, item in sorted(created)],
                                    errors=sorted(errors, key=lambda e: e.row_number),
                                    message=f"Bulk import complete. {len(created)} created, {len(errors)} skipped.")
    seal_result(receipt, result, recovery_key)
    session.commit()
    return result


def reset_user_password(
    session: Session,
    user_id: uuid.UUID,
    admin_user: User,
    mode: str = "generate",
    custom_password: Optional[str] = None,
) -> tuple[bool, Optional[str]]:
    """
    Reset a user's password, force must_change_password=True, revoke sessions, and log audit event.
    """
    u = session.get(User, user_id, with_for_update=True, populate_existing=True)
    if not u:
        return False, None

    if mode == "custom" and not custom_password:
        raise DomainException("Custom password required", status_code=422)
    if mode == "custom":
        temp_pass = custom_password
    else:
        temp_pass = secrets.token_urlsafe(10)

    if mode == "custom" and session.get(FirstLogin, u.id):
        check_login_password(temp_pass)
    u.password_hash = get_password_hash(temp_pass)
    u.must_change_password = True
    u.updated_at = get_naive_utc_now()
    session.add(u)

    # Revoke active sessions for target user
    revoke_user_sessions(session, user_id, commit=False)

    # Audit log
    create_audit_event(
        session=session,
        actor_id=admin_user.id,
        action_type=AdminActionType.password_reset,
        target_user_id=user_id,
        metadata_dict={"mode": mode, "user_email": u.email},
        commit=False,
    )

    session.commit()
    session.refresh(u)
    return True, temp_pass if mode == "generate" else None


def suspend_user(
    session: Session,
    user_id: uuid.UUID,
    admin_user: User,
) -> tuple[bool, bool]:
    """
    Suspend a user account, revoke active sessions, and log audit event.
    Returns (success, had_unsynced_work).
    """
    u = session.get(User, user_id, with_for_update=True, populate_existing=True)
    if not u:
        return False, False

    u.status = AccountStatus.suspended
    u.updated_at = get_naive_utc_now()
    session.add(u)

    # Revoke sessions
    revoke_user_sessions(session, user_id, commit=False)

    # Check unsynced work
    pending_count = session.exec(
        select(func.count(col(Submission.id))).where(
            col(Submission.student_id) == user_id,
            col(Submission.sync_status) == SyncStatus.pending
        )
    ).first() or 0

    create_audit_event(
        session=session,
        actor_id=admin_user.id,
        action_type=AdminActionType.account_suspended,
        target_user_id=user_id,
        metadata_dict={"user_email": u.email, "pending_count": pending_count},
        commit=False,
    )

    session.commit()
    return True, pending_count > 0


def reactivate_user(
    session: Session,
    user_id: uuid.UUID,
    admin_user: User,
) -> bool:
    """
    Reactivate a suspended user account and log audit event.
    """
    u = session.get(User, user_id, with_for_update=True, populate_existing=True)
    if not u:
        return False

    u.status = AccountStatus.active
    u.updated_at = get_naive_utc_now()
    session.add(u)

    create_audit_event(
        session=session,
        actor_id=admin_user.id,
        action_type=AdminActionType.account_reactivated,
        target_user_id=user_id,
        metadata_dict={"user_email": u.email},
        commit=False,
    )

    session.commit()
    return True


def force_logout_user(
    session: Session,
    user_id: uuid.UUID,
    admin_user: User,
) -> bool:
    """
    Revoke all active refresh token sessions for a user and log audit event.
    """
    u = session.get(User, user_id, with_for_update=True, populate_existing=True)
    if not u:
        return False

    revoke_user_sessions(session, user_id, commit=False)

    create_audit_event(
        session=session,
        actor_id=admin_user.id,
        action_type=AdminActionType.force_logout,
        target_user_id=user_id,
        metadata_dict={"user_email": u.email},
        commit=False,
    )

    session.commit()
    return True


def revoke_user_sessions(session: Session, user_id: uuid.UUID, commit: bool = True) -> None:
    """
    Internal helper to set is_revoked=True for all refresh tokens of a user.
    """
    session.exec(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, col(RefreshToken.is_revoked).is_(False))
        .values(is_revoked=True)
    )
    if commit:
        session.commit()
