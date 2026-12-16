"""
Offline Sync Engine Service.

Handles transaction batch processing, payload normalization, sequence management,
and conflict resolution for offline-first client synchronization.
"""

from __future__ import annotations

import uuid
from collections import Counter
from datetime import datetime, timezone

from sqlalchemy import text as sa_text
from sqlalchemy.exc import DataError, IntegrityError
from sqlmodel import Session, col, select

from app.core.config import settings
from app.core.exceptions import DomainException, PermissionDeniedError, MutationRejected as Rejection
from app.services import curriculum_service
from app.schemas.courses import CourseCreate, CourseUpdate
from app.services.submission_service import (
    answer_digest, apply_submission, lock_student_pairs, merge_submission_content,
)
from app.models.base import get_naive_utc_now
from app.models.user import User, UserRole, AccountStatus
from app.models import Assignment, Course, Module, Submission
from app.models.module import CurriculumDeletion
from app.models.transaction import TransactionLog
from app.models.assignment import SubmissionConflict
from app.schemas.sync import (
    SyncBatchRequest, SyncTransactionIn,
    SyncBatchResponse,
    SyncTransactionResult,
    _coerce_uuid,
    CURRENT_SCHEMA_VERSION,
    MIN_SUPPORTED_SCHEMA_VERSION,
)
import app.crud.sync as crud_sync


def _to_naive_utc(dt: datetime | None, fallback: datetime) -> datetime:
    if dt is None:
        return fallback
    return dt.astimezone(timezone.utc).replace(tzinfo=None) if dt.tzinfo else dt


class ServerSequenceGenerator:
    """Fetch actual sequence values. Concurrent batches can interleave safely."""

    def __init__(self, session: Session, count: int = 1):
        if session.get_bind().dialect.name == "postgresql":
            self.values = iter(session.execute(sa_text(
                "SELECT nextval('tx_log_server_seq') FROM generate_series(1, :n)"
            ), {"n": count}).scalars().all())
        else:
            start = crud_sync.get_latest_server_sequence(session) + 1
            self.values = iter(range(start, start + count))

    def next(self) -> int:
        return next(self.values)


def normalize_payload(payload: dict, schema_version: int, entity_type: str) -> dict:
    data = dict(payload)
    if entity_type == "submission":
        for old, new in (("score", "grade"), ("body", "content"), ("ver", "version"),
                         ("gradeStatus", "grade_status"), ("derivedFrom", "derived_from")):
            if old in data and new not in data:
                data[new] = data.pop(old)
        if schema_version < 4:
            # Original targets are generation zero. Keep their stored payloads stable.
            data.pop("assessment_generation", None)
        if schema_version == 1 and "assignment_id" in data:
            data["assignment_id"] = str(data["assignment_id"]).removeprefix("assign-")
        # Older clients use version 1 both for first writes and for reviewed edits.
        if schema_version < 3 and "assignment_id" in data and "grade" not in data:
            if data.get("version") is None:
                data["version"] = 1
    return data


def _course(session: Session, actor: User, course_id: uuid.UUID) -> Course:
    course = session.get(Course, course_id)
    if not course:
        raise Rejection("Missing course", "missing_parent", True)
    if course.is_deleted:
        raise Rejection("Course was deleted", "deleted_parent")
    if actor.role != UserRole.admin and course.educator_id != actor.id:
        raise Rejection("Unauthorized course mutation", "forbidden")
    return course


def _complete_draft(data: dict) -> bool:
    """True when an UPDATE carries every field a CREATE needs.

    Older clients answer a rejected first create with a full-state update under
    the same local ID. Only a self-sufficient payload may create the item; a
    sparse update still waits for its parent (retryable missing_parent).
    """
    return all(any(k in data for k in names) for names in (
        ("course_id", "courseId"), ("title",), ("type", "content_type", "contentType"),
        ("sequenceOrder", "order_index", "orderIndex"),
    ))


def _author(session: Session, actor: User, tx: SyncTransactionIn, data: dict) -> None:
    if actor.role not in (UserRole.educator, UserRole.admin):
        raise Rejection("Unauthorized: Only educators can create or edit courses and modules", "forbidden")
    if tx.entity_type == "course":
        course = session.get(Course, tx.entity_id, with_for_update=True, populate_existing=True)
        if course:
            _course(session, actor, course.id)
            curriculum_service.edit_course(course, CourseUpdate.model_validate(data))
        else:
            fields = CourseCreate.model_validate(data)
            session.add(Course(id=tx.entity_id, educator_id=actor.id, **fields.model_dump()))
        return

    module = session.get(Module, tx.entity_id)
    if not module:
        if session.get(CurriculumDeletion, tx.entity_id):
            raise Rejection("Curriculum item was deleted", "deleted_parent")
        if tx.action.startswith("UPDATE") and (tx.schema_version >= 4 or not _complete_draft(data)):
            raise Rejection("Missing curriculum item", "missing_parent", True)
    elif tx.action.startswith("CREATE"):
        raise Rejection("Curriculum item already exists", "identity")
    parent = data.get("course_id", data.get("courseId"))
    course_id = _coerce_uuid(parent) if parent else (module.course_id if module else None)
    if not course_id or (module and module.course_id != course_id):
        raise Rejection("Invalid module course")
    _course(session, actor, course_id)
    curriculum_service.sync_module(session, module, tx.entity_id, course_id, tx.entity_type, data,
                                   legacy=tx.schema_version < 4)


def _accepted(log: TransactionLog) -> SyncTransactionResult:
    files = log.payload.get("attachments", []) if log.entity_type == "submission" else []
    return SyncTransactionResult(
        transaction_id=log.id, status="accepted", server_sequence=log.server_sequence,
        synced_at=log.server_received_at, submission_version=log.applied_version,
        reviewed_answer=log.reviewed_answer,
        attachment_refs=[f["sha256"] for f in files or [] if isinstance(f, dict) and "sha256" in f],
    )


def _is_activity(tx: SyncTransactionIn) -> bool:
    return tx.entity_type in ("module_progress", "quiz_attempt") or (
        tx.entity_type == "module" and tx.action == "COMPLETE_MODULE"
    )


_ACTIONS = {
    "course": {"CREATE_COURSE", "UPDATE_COURSE", "CREATE", "UPDATE"},
    "module": {"CREATE_MODULE", "UPDATE_MODULE", "CREATE", "UPDATE", "COMPLETE_MODULE"},
    "assignment": {"CREATE_ASSIGNMENT", "UPDATE_ASSIGNMENT", "CREATE", "UPDATE"},
    "submission": {"CREATE_SUBMISSION", "GRADE_ASSIGNMENT", "CREATE", "UPDATE", "DELETE"},
    "module_progress": {"COMPLETE_MODULE"},
    "quiz_attempt": {"SUBMIT_ASSIGNMENT"},
    "cohort_enrollment": {"UPDATE_ROSTER"},
}


def _lock_batch_parents(session: Session, actor: User, items: list[SyncTransactionIn]) -> None:
    """Reserve shared parents in a common order before any multi-item writes.

    Sorting the mutations alone doesn't work. A grade routes to an assignment
    by submission ID, which can give two batches opposite assignment orders.
    Recheck ownership and active status inside each item's savepoint as usual.
    """
    writes = [t for t in items if t.entity_type in ("course", "module", "assignment", "submission")
              and not _is_activity(t) and t.action in _ACTIONS[t.entity_type]]
    if len(writes) < 2:
        return
    author = actor.role in (UserRole.educator, UserRole.admin)
    courses = {t.entity_id for t in writes if author and t.entity_type == "course"}
    modules = {t.entity_id for t in writes if author and t.entity_type in ("module", "assignment")}
    submissions = {t.entity_id for t in writes if t.entity_type == "submission"}
    assignment_ids = set(modules)
    course_ids = set(courses)
    for tx in writes:
        if author and tx.entity_type in ("module", "assignment"):
            parent = tx.payload.get("course_id", tx.payload.get("courseId"))
            if parent:
                course_ids.add(_coerce_uuid(parent))
        elif tx.entity_type == "submission" and actor.role == UserRole.student:
            data = normalize_payload(tx.payload, tx.schema_version, tx.entity_type)
            if data.get("assignment_id"):
                assignment_ids.add(_coerce_uuid(data["assignment_id"]))
    if submissions:
        assignment_ids.update(session.exec(select(Submission.assignment_id).where(
            col(Submission.id).in_(submissions)
        )).all())
    if modules:
        course_ids.update(session.exec(select(Module.course_id).where(col(Module.id).in_(modules))).all())
    if assignment_ids:
        course_ids.update(session.exec(select(Assignment.course_id).where(
            col(Assignment.id).in_(assignment_ids)
        )).all())
    if not course_ids:
        return
    parents = select(Course.id).where(col(Course.id).in_(course_ids))
    if actor.role == UserRole.educator:
        parents = parents.where(Course.educator_id == actor.id)
    locked = session.exec(parents.order_by(Course.id).with_for_update(read=not courses)).all()
    for model, ids, shared in (
        (Module, modules, False),
        (Assignment, assignment_ids, not modules),
    ):
        if ids:
            session.exec(select(model.id).where(
                col(model.id).in_(ids), col(model.course_id).in_(locked)
            ).order_by(model.id).with_for_update(read=shared)).all()
    if actor.role == UserRole.student and assignment_ids:
        lock_student_pairs(session, actor.id, assignment_ids)


def _activity_modules(session: Session, actor: User, transactions: list[SyncTransactionIn],
                      existing: dict) -> dict[uuid.UUID, crud_sync.ModuleAccess]:
    """Check every new student activity target in one read-only query.

    A target that another item in this batch writes is left out, so its
    per-item read sees that write. Other roles are rejected before the lookup.
    """
    if actor.role != UserRole.student:
        return {}
    written = {t.entity_id for t in transactions if not _is_activity(t)}
    return crud_sync.get_module_access(session, (
        t.entity_id for t in transactions
        if _is_activity(t) and t.entity_id not in written and t.transaction_id not in existing
    ), actor.id if settings.COHORT_MODE == "enforce" else None)


def _apply(session: Session, actor: User, tx: SyncTransactionIn, sequence: int,
           existing: TransactionLog | SubmissionConflict | None,
           active_modules: dict[uuid.UUID, crud_sync.ModuleAccess] | None = None,
           *, from_campus: bool = False) -> SyncTransactionResult:
    if not MIN_SUPPORTED_SCHEMA_VERSION <= tx.schema_version <= CURRENT_SCHEMA_VERSION:
        return SyncTransactionResult(transaction_id=tx.transaction_id, status="unsupported_schema_version",
                                     code="upgrade", error="Unsupported schema version")
    data = normalize_payload(tx.payload, tx.schema_version, tx.entity_type)
    if tx.reviewed_answer is not None and not from_campus:
        raise Rejection("Only a paired site can supply a relay digest", "forbidden")
    if (from_campus and tx.entity_type == "submission" and actor.role == UserRole.educator
            and tx.reviewed_answer is None):
        raise Rejection("Review legacy campus grades before delivery", "unverified_grade")
    if isinstance(existing, SubmissionConflict):
        if (existing.user_id, "submission", existing.submission_id, existing.action,
                existing.payload) != (actor.id, tx.entity_type, tx.entity_id, tx.action, data):
            raise Rejection("Transaction ID reused for a different mutation", "identity")
        return SyncTransactionResult.model_validate(existing.result)
    if existing:
        previous = normalize_payload(existing.payload, existing.schema_version, existing.entity_type)
        if (existing.user_id, existing.entity_type, existing.entity_id, existing.action,
                previous) != (actor.id, tx.entity_type, tx.entity_id, tx.action, data):
            raise Rejection("Transaction ID reused for a different mutation", "identity")
        if tx.reviewed_answer is not None and existing.reviewed_answer != tx.reviewed_answer:
            raise Rejection("Different campus answer for this transaction", "diverged")
        return _accepted(existing)

    if tx.entity_type not in _ACTIONS:
        raise Rejection("Unsupported entity", "unsupported_entity")
    if tx.action not in _ACTIONS[tx.entity_type]:
        raise Rejection("Action does not match entity", "unsupported_action")

    now = get_naive_utc_now()
    client_time = _to_naive_utc(tx.client_timestamp, now)
    version = None
    reviewed_answer = None
    if tx.entity_type == "submission":
        sub, conflict = apply_submission(session, actor, tx, data, client_time, sequence)
        if conflict:
            result = SyncTransactionResult(
                transaction_id=tx.transaction_id, status="rejected", code=conflict,
                error=("BR-6 Version Conflict" if conflict == "version_conflict"
                       else "Cannot modify an already graded submission (BR-4)"),
                server_content=sub.content, submission_version=sub.version,
            )
            # The rejection mutates conflict state. Replay its exact response
            # without reopening a resolved case or forwarding it as accepted.
            session.add(SubmissionConflict(
                id=tx.transaction_id, user_id=actor.id, submission_id=sub.id,
                action=tx.action, payload=data, result=result.model_dump(mode="json"),
            ))
            session.flush()
            return result
        version = sub.version
        if settings.CAMPUS_MODE or tx.reviewed_answer is not None:
            reviewed_answer = answer_digest(sub)
            if tx.reviewed_answer is not None and tx.reviewed_answer != reviewed_answer:
                # The savepoint rolls back a different merge before acknowledging it.
                raise Rejection("Cloud answer differs from the campus answer", "diverged")
    elif _is_activity(tx):
        if actor.role != UserRole.student:
            raise Rejection("Unauthorized student activity", "forbidden")
        access = (active_modules or {}).get(tx.entity_id)
        if access is None:
            # A target touched by another item skipped the batch lookup.
            student_id = actor.id if settings.COHORT_MODE == "enforce" else None
            access = crud_sync.get_module_access(session, [tx.entity_id], student_id)[tx.entity_id]
        if access == "unenrolled":
            raise Rejection("Course enrollment required", "enrollment_required", status_code=403)
        if access == "missing":
            if session.get(CurriculumDeletion, tx.entity_id):
                raise Rejection("Curriculum item was deleted", "deleted_parent")
            raise Rejection("Missing module", "missing_parent", True)
        if tx.entity_type != "quiz_attempt" and not isinstance(data.get("isCompleted"), bool):
            raise Rejection("Invalid completion")
    elif tx.entity_type in ("course", "module", "assignment"):
        _author(session, actor, tx, data)
    elif tx.entity_type == "cohort_enrollment":
        if actor.role != UserRole.educator:
            raise Rejection("Unauthorized roster", "forbidden")
        _course(session, actor, _coerce_uuid(data.get("courseId")))

    log = TransactionLog(
        id=tx.transaction_id, user_id=actor.id, entity_type=tx.entity_type, entity_id=tx.entity_id,
        action=tx.action, payload=data, schema_version=tx.schema_version, server_sequence=sequence,
        applied_version=version, reviewed_answer=reviewed_answer, server_received_at=now, client_timestamp=client_time,
        synced_at=None if settings.CAMPUS_MODE else now,
    )
    session.add(log)
    session.flush()
    return _accepted(log)


def process_sync_batch(session: Session, user_id: uuid.UUID, batch: SyncBatchRequest,
                       *, from_campus: bool = False) -> SyncBatchResponse:
    """Apply parents first, retaining input order for writes to the same entity."""
    if not batch.transactions:
        return SyncBatchResponse(results=[], synced_count=0, error_count=0)

    actor = session.get(User, user_id)
    if not actor or actor.status != AccountStatus.active:
        raise PermissionDeniedError()
    priority = {"course": 0, "module": 1, "assignment": 1}
    transactions = sorted(batch.transactions, key=lambda t: (priority.get(t.entity_type, 2), t.entity_id))
    ids = [t.transaction_id for t in transactions]
    if session.get_bind().dialect.name == "postgresql":
        if actor.role == UserRole.student and settings.COHORT_MODE == "enforce":
            # Cohort auditing imports the campus relay, which uses this module.
            from app.services.cohorts import lock_placements

            lock_placements(session, shared=True)
        # Serialize simultaneous retries before looking up the durable receipts.
        keys = sorted({int.from_bytes(i.bytes[:8], "big", signed=True) for i in ids})
        session.execute(sa_text(
            "SELECT pg_advisory_xact_lock(k) FROM unnest(CAST(:ids AS bigint[])) k ORDER BY k"
        ), {"ids": keys}).all()
    elif session.get_bind().dialect.name == "sqlite":
        # SQLite's legacy transaction mode can release a SAVEPOINT as a commit.
        if not session.connection().connection.driver_connection.in_transaction:
            session.connection().exec_driver_sql("BEGIN")
    repeats = Counter(ids)
    existing: dict[uuid.UUID, TransactionLog | SubmissionConflict] = {
        **crud_sync.get_transaction_logs_by_ids(session, ids),
        **crud_sync.get_conflict_receipts(session, ids),
    }
    active_modules = _activity_modules(session, actor, transactions, existing)
    if session.get_bind().dialect.name == "postgresql":
        _lock_batch_parents(session, actor, [t for t in transactions if t.transaction_id not in existing])
    sequences = ServerSequenceGenerator(session, len(transactions))
    results = []
    for tx in transactions:
        try:
            with session.begin_nested():
                result = _apply(session, actor, tx, sequences.next(), existing.get(tx.transaction_id),
                                active_modules, from_campus=from_campus)
            if repeats[tx.transaction_id] > 1 and tx.transaction_id not in existing:
                if result.status == "accepted":
                    existing[tx.transaction_id] = session.get(TransactionLog, tx.transaction_id)
                elif result.server_content is not None:
                    existing[tx.transaction_id] = session.get(SubmissionConflict, tx.transaction_id)
        except DomainException as exc:
            result = SyncTransactionResult(transaction_id=tx.transaction_id, status="rejected",
                                           code=getattr(exc, "code", "invalid"), error=exc.message,
                                           retryable=getattr(exc, "retryable", False))
        except (ValueError, TypeError, KeyError, DataError, IntegrityError):
            result = SyncTransactionResult(transaction_id=tx.transaction_id, status="rejected",
                                           code="invalid", error="Invalid sync mutation")
        results.append(result)

    # Rejected edits can still create durable conflicts. Never publish a receipt
    # before commit. A transaction failure propagates as a retryable HTTP error.
    session.commit()
    accepted = sum(r.status == "accepted" for r in results)
    return SyncBatchResponse(results=results, synced_count=accepted, error_count=len(results) - accepted)


def post_sync_telemetry(user_id: uuid.UUID, synced_count: int) -> None:
    """
    Non-blocking async background task executed after returning POST /sync response.
    Handles post-sync metrics logging and side-effects without blocking HTTP execution.
    """
    if synced_count > 0:
        import logging
        logger = logging.getLogger("asala_hub.sync")
        logger.info(f"Post-sync telemetry: user {user_id} successfully synced {synced_count} offline transactions.")
