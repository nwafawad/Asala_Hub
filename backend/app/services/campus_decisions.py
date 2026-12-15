"""Paired-node decisions. Never dispatch these through the client sync handler."""

import hashlib
import json
from uuid import UUID
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlmodel import Session

from app.core.exceptions import MutationRejected, DomainException
from app.models import (
    AccountStatus, Submission, SubmissionConflict, SyncStatus, TransactionLog,
    User, UserRole, get_naive_utc_now,
)
from app.schemas.sync import SubmissionContentPayload, SyncBatchResponse, SyncTransactionIn, SyncTransactionResult
from app.services.submission_service import _lock_parents, replace_answer_by_review
from app.services.sync_service import ServerSequenceGenerator

DECISION = "campus_resolution"
ACTION = "RESOLVE_SUBMISSION"


class Decision(BaseModel, extra="forbid"):
    reviewer: UUID
    candidate: UUID | None
    before: str = Field(pattern="^[a-f0-9]{64}$")
    answer: SubmissionContentPayload
    grade: float | None = Field(ge=0, le=100)
    note: str | None
    grade_status: Literal["graded", "needs_revision"] | None = None
    feedback: str | None = Field(default=None, max_length=2000)


def fingerprint(sub: Submission) -> str:
    state = [str(sub.student_id), str(sub.assignment_id), sub.version, sub.content,
             sub.attachments or [], sub.grade, sub.feedback]
    # Keep older fingerprints valid for ordinary scores.
    if sub.grade_status == "needs_revision":
        state.append(sub.grade_status)
    return hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()


def enqueue(session: Session, sub: Submission, before: str, candidate: UUID | None) -> None:
    """Persist the exact decision in the same transaction as local resolution."""
    decision = Decision(
        reviewer=sub.resolved_by, candidate=candidate, before=before,
        answer=SubmissionContentPayload(
            assignment_id=sub.assignment_id, version=sub.version,
            content=sub.content, attachments=sub.attachments or [],
        ),
        grade=sub.grade, note=sub.resolution_note, grade_status=sub.grade_status, feedback=sub.feedback,
    )
    session.add(TransactionLog(
        user_id=sub.student_id, entity_id=sub.id, entity_type=DECISION, action=ACTION,
        payload=decision.model_dump(mode="json"), client_timestamp=sub.resolved_at,
        server_sequence=ServerSequenceGenerator(session).next(), applied_version=sub.version,
    ))


def _apply(session: Session, actor: User, tx: SyncTransactionIn) -> TransactionLog:
    if (actor.role != UserRole.student or actor.status != AccountStatus.active
            or tx.action != ACTION or tx.schema_version != 1):
        raise MutationRejected("Invalid decision envelope", "forbidden")
    decision = Decision.model_validate(tx.payload)
    if session.get_bind().dialect.name == "postgresql":
        key = int.from_bytes(tx.transaction_id.bytes[:8], "big", signed=True)
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})
    previous = session.get(TransactionLog, tx.transaction_id)
    if previous:
        if (previous.user_id, previous.entity_type, previous.action, previous.entity_id, previous.payload) != (
                actor.id, DECISION, ACTION, tx.entity_id, tx.payload):
            raise MutationRejected("Mismatched decision", "identity")
        return previous
    if session.get(SubmissionConflict, tx.transaction_id):
        raise MutationRejected("Transaction already used", "identity")
    reviewer = session.get(User, decision.reviewer, with_for_update={"read": True}, populate_existing=True)
    if not reviewer or reviewer.role != UserRole.admin or reviewer.status != AccountStatus.active:
        raise MutationRejected("Inactive or missing reviewer", "forbidden")

    answer = decision.answer
    _lock_parents(session, answer.assignment_id)
    sub = session.get(Submission, tx.entity_id, with_for_update=True, populate_existing=True)
    if (not sub or sub.is_deleted or sub.student_id != actor.id or sub.assignment_id != answer.assignment_id
            or sub.sync_status == SyncStatus.conflict or sub.version + 1 != answer.version
            or fingerprint(sub) != decision.before):
        raise MutationRejected("Cloud answer requires separate review", "diverged")
    now = get_naive_utc_now()
    replace_answer_by_review(
        sub, answer.content, [file.model_dump() for file in answer.attachments],
        grade=decision.grade, feedback=decision.feedback, grade_status=decision.grade_status or "graded",
    )
    sub.merge_transaction_id = None
    sub.version += 1
    sub.sync_status = SyncStatus.synced
    sub.resolution_status = "resolved"
    sub.resolved_by, sub.resolved_at, sub.resolution_note = reviewer.id, now, decision.note
    sub.updated_at = now
    log = TransactionLog(
        id=tx.transaction_id, user_id=actor.id, entity_type=DECISION, entity_id=sub.id, action=ACTION,
        payload=tx.payload, applied_version=sub.version, server_sequence=ServerSequenceGenerator(session).next(),
        server_received_at=now, synced_at=now, client_timestamp=now,
    )
    session.add(log)
    return log


def receive(session: Session, actor: User, tx: SyncTransactionIn) -> SyncBatchResponse:
    try:
        log = _apply(session, actor, tx)
        result = SyncTransactionResult(
            transaction_id=tx.transaction_id, status="accepted", server_sequence=log.server_sequence,
            submission_version=log.applied_version, synced_at=log.server_received_at,
        )
        session.commit()
        return SyncBatchResponse(results=[result], synced_count=1, error_count=0)
    except (DomainException, ValueError, TypeError) as error:
        session.rollback()
        result = SyncTransactionResult(transaction_id=tx.transaction_id, status="rejected",
                                       code=getattr(error, "code", "invalid"))
        return SyncBatchResponse(results=[result], synced_count=0, error_count=1)
