"""Admin audit writes, unresolved submission conflicts and operational health."""
from __future__ import annotations

import json
import uuid
from typing import List, Dict, Optional
from sqlmodel import Session, select, func, or_, col
from sqlalchemy.orm import joinedload

from app.core.config import settings
from app.services import campus_decisions, submission_service
from app.core.exceptions import ResourceConflictError
from app.models import User, Submission, SyncStatus, TransactionLog
from app.models.audit import AdminAuditEvent, AdminActionType
from app.models.base import get_naive_utc_now
from app.schemas.admin import ConflictResolutionRequest, ConflictSubmissionRead, AdminHealthResponse
from app.crud.admin_queries import (
    get_dashboard_stats, get_recent_audit_events, get_user_detail_for_admin, get_users_for_admin,
)


def create_audit_event(
    session: Session,
    actor_id: uuid.UUID,
    action_type: AdminActionType,
    target_user_id: Optional[uuid.UUID] = None,
    metadata_dict: Optional[dict] = None,
    commit: bool = True,
) -> AdminAuditEvent:
    """
    Log an administrative audit event for compliance tracking.
    """
    event = AdminAuditEvent(
        actor_id=actor_id,
        action_type=action_type,
        target_user_id=target_user_id,
        metadata_json=json.dumps(metadata_dict) if metadata_dict else None,
    )
    session.add(event)
    if commit:
        session.commit()
        session.refresh(event)
    return event


def get_unresolved_conflicts(
    session: Session, skip: int = 0, limit: int = 100
) -> List[ConflictSubmissionRead]:
    """
    Retrieve paginated list of active submission conflicts awaiting resolution.
    """
    query = (
        select(Submission)
        .where(
            col(Submission.sync_status) == SyncStatus.conflict,
            col(Submission.is_deleted) == False,
            or_(
                col(Submission.resolution_status) != "resolved",
                col(Submission.resolution_status) == None,
            ),
        )
        .options(
            joinedload(getattr(Submission, "assignment")),
            joinedload(getattr(Submission, "student")),
        )
        .order_by(col(Submission.submitted_at).desc())
        .offset(skip)
        .limit(limit)
    )

    submissions = session.exec(query).all()
    results: List[ConflictSubmissionRead] = []

    for sub in submissions:
        item = ConflictSubmissionRead(
            id=sub.id,
            assignment_id=sub.assignment_id,
            student_id=sub.student_id,
            content=sub.content,
            submitted_at=sub.submitted_at,
            sync_status=sub.sync_status,
            grade=sub.grade,
            feedback=sub.feedback,
            grade_status=sub.grade_status,
            version=sub.version,
            conflict_transaction_id=sub.conflict_transaction_id,
            conflict_payload=sub.conflict_payload,
            resolution_status=sub.resolution_status,
            resolved_by=sub.resolved_by,
            resolved_at=sub.resolved_at,
            resolution_note=sub.resolution_note,
            assignment_title=sub.assignment.title if sub.assignment else None,
            student_name=sub.student.full_name if sub.student else None,
            student_email=sub.student.email if sub.student else None,
        )
        results.append(item)

    return results


def get_submission_for_resolution(session: Session, submission_id: uuid.UUID) -> Optional[Submission]:
    return session.exec(
        select(Submission)
        .where(col(Submission.id) == submission_id, col(Submission.is_deleted) == False)
        .with_for_update(of=Submission)
        .execution_options(populate_existing=True)
        .options(
            joinedload(getattr(Submission, "assignment")),
            joinedload(getattr(Submission, "student")),
        )
    ).first()


def resolve_submission_conflict(
    session: Session,
    submission: Submission,
    resolution_in: ConflictResolutionRequest,
    admin_user: User,
    commit: bool = True
) -> Submission:
    # get_submission_for_resolution holds the row lock. A later candidate can
    # change without a content version change. Only legacy rows use a null ID.
    if submission.conflict_transaction_id != resolution_in.conflict_transaction_id:
        raise ResourceConflictError("The conflict changed. Review the current candidate.")
    now = get_naive_utc_now()

    before = campus_decisions.fingerprint(submission) if settings.CAMPUS_MODE else None
    content, attachments = submission.content, submission.attachments or []
    if resolution_in.strategy in ("accept_client", "manual_merge") and resolution_in.content is not None:
        content = resolution_in.content
    if resolution_in.strategy == "accept_client" and submission.conflict_payload:
        if resolution_in.content is None:
            content = submission.conflict_payload.get("content", "")
        if "attachments" in submission.conflict_payload:
            attachments = submission.conflict_payload["attachments"]
    # A grade assesses one answer. Replacing it removes the grade, its status and
    # feedback, unless this decision regrades explicitly.
    submission_service.replace_answer_by_review(
        submission, content, attachments, grade=resolution_in.grade,
        feedback=resolution_in.feedback, grade_status=resolution_in.grade_status,
    )
    submission.conflict_payload = None
    submission.conflict_transaction_id = None
    submission.sync_status = SyncStatus.synced
    submission.resolution_status = "resolved"
    submission.resolved_by = admin_user.id
    submission.resolved_at = now
    submission.resolution_note = resolution_in.resolution_note
    submission.merge_transaction_id = None
    submission.version += 1
    submission.updated_at = now

    session.add(submission)
    if before is not None:
        campus_decisions.enqueue(session, submission, before, resolution_in.conflict_transaction_id)
    if commit:
        session.commit()
        session.refresh(submission)
    return submission


def get_admin_health_metrics(session: Session) -> AdminHealthResponse:
    db_status = "connected"
    try:
        session.exec(select(1))
    except Exception:
        db_status = "disconnected"

    tx_stats = session.exec(
        select(
            func.count(col(TransactionLog.id)),
            func.max(col(TransactionLog.server_sequence))
        )
    ).first() or (0, 0)
    total_tx = tx_stats[0] or 0
    max_seq = tx_stats[1] or 0

    unresolved_conflicts = session.exec(
        select(func.count(col(Submission.id))).where(
            col(Submission.sync_status) == SyncStatus.conflict,
            col(Submission.is_deleted) == False,
            or_(
                col(Submission.resolution_status) != "resolved",
                col(Submission.resolution_status) == None,
            ),
        )
    ).first() or 0

    role_rows = session.exec(
        select(User.role, func.count(col(User.id))).group_by(User.role)
    ).all()
    
    users_count: Dict[str, int] = {"student": 0, "educator": 0, "admin": 0}
    for role_val, count_val in role_rows:
        role_key = role_val.value if hasattr(role_val, "value") else str(role_val)
        users_count[role_key] = count_val or 0

    return AdminHealthResponse(
        status="ok" if db_status == "connected" else "error",
        database=db_status,
        total_transaction_logs=total_tx,
        unresolved_conflicts=unresolved_conflicts,
        max_server_sequence=max_seq,
        users_count=users_count,
    )
