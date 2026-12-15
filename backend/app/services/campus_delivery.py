"""Durable campus delivery records for changes that do not arrive through /sync."""

from uuid import NAMESPACE_URL, uuid5

from sqlmodel import Session

from app.core.config import settings
from app.core.exceptions import ResourceConflictError
from app.models import Submission, TransactionLog, User, get_naive_utc_now
from app.schemas.assignments import GradeUpdate
from app.schemas.sync import CURRENT_SCHEMA_VERSION, GradePayload
from app.services.submission_service import answer_digest
from app.services.sync_service import ServerSequenceGenerator

GRADE_ACTION = "GRADE_ASSIGNMENT"


def record_rest_grade(session: Session, actor: User, sub: Submission, grade: GradeUpdate) -> None:
    """Queue a REST grade for the cloud in the caller's transaction.

    Call after the grade is applied and before commit, so the grade and its
    delivery record commit or roll back together. The ID is derived from the
    resulting revision, so a repeated call can never add a second record.
    """
    if not settings.CAMPUS_MODE:
        return
    log_id = uuid5(NAMESPACE_URL, f"asala:rest-grade:{sub.id}:{sub.version}")
    if session.get(TransactionLog, log_id):
        raise ResourceConflictError("Grade delivery ID already exists. Review this submission.")
    now = get_naive_utc_now()
    payload = GradePayload.model_validate(grade.model_dump())
    session.add(TransactionLog(
        id=log_id, user_id=actor.id, entity_type="submission", entity_id=sub.id, action=GRADE_ACTION,
        payload=payload.model_dump(mode="json"), schema_version=CURRENT_SCHEMA_VERSION,
        server_sequence=ServerSequenceGenerator(session).next(), applied_version=sub.version,
        reviewed_answer=answer_digest(sub), server_received_at=now, client_timestamp=now,
    ))
    session.flush()
