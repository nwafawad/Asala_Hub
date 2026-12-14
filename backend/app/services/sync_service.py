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
from sqlmodel import Session

from app.core.config import settings
from app.core.exceptions import DomainException, PermissionDeniedError
from app.crud.modules import mirror_assignment
from app.crud.assignments import get_user_submission_for_assignment
from app.models.base import get_naive_utc_now
from app.models.user import User, UserRole, AccountStatus
from app.models import Assignment, Course, Module, ContentType
from app.models.transaction import TransactionLog
from app.models.assignment import Submission, SyncStatus
from app.schemas.sync import (
    SyncBatchRequest, SyncTransactionIn,
    SyncBatchResponse,
    SyncTransactionResult,
    SubmissionContentPayload,
    GradePayload,
    _coerce_uuid,
    CURRENT_SCHEMA_VERSION,
    MIN_SUPPORTED_SCHEMA_VERSION,
)
import app.crud.sync as crud_sync


def merge_submission_content(server_text: str, client_text: str) -> tuple[bool, str]:
    """
    BR-6 line-based merge heuristic.
    
    Attempts to merge non-overlapping text changes between server_text and client_text.
    
    Returns:
        (bool, str): (True, merged_text) if clean non-conflicting merge,
                     (False, "") if an overlapping conflicting line edit is detected.
    """
    if server_text == client_text:
        return True, server_text

    if not server_text:
        return True, client_text
    if not client_text:
        return True, server_text

    # Extension / Append shortcut checks
    if client_text.startswith(server_text):
        return True, client_text
    if server_text.startswith(client_text):
        return True, server_text

    server_lines = [line.strip() for line in server_text.splitlines() if line.strip()]
    client_lines = [line.strip() for line in client_text.splitlines() if line.strip()]

    # Single line edit check: if both are 1 line and differ -> conflicting choice (e.g. Option A vs Option B)
    if len(server_lines) == 1 and len(client_lines) == 1 and server_lines[0] != client_lines[0]:
        return False, ""

    # Check key prefixes if present (e.g. "Answer: Option A" vs "Answer: Option B")
    for s_line in server_lines:
        for c_line in client_lines:
            if s_line != c_line:
                s_key = s_line.split(":")[0].strip() if ":" in s_line else None
                c_key = c_line.split(":")[0].strip() if ":" in c_line else None
                if s_key and c_key and s_key == c_key:
                    return False, ""

    # Non-overlapping line addition merge: preserve order
    merged_lines = []
    seen = set()

    for line in server_lines:
        if line not in seen:
            merged_lines.append(line)
            seen.add(line)

    for line in client_lines:
        if line not in seen:
            merged_lines.append(line)
            seen.add(line)

    return True, "\n".join(merged_lines) + "\n"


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
        for old, new in (("score", "grade"), ("body", "content"), ("ver", "version")):
            if old in data and new not in data:
                data[new] = data.pop(old)
        if schema_version == 1 and "assignment_id" in data:
            data["assignment_id"] = str(data["assignment_id"]).removeprefix("assign-")
            if data.get("version") is None:
                data["version"] = 1
    return data


class Rejection(DomainException):
    def __init__(self, message: str, code: str = "invalid", retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def _course(session: Session, actor: User, course_id: uuid.UUID) -> Course:
    course = session.get(Course, course_id)
    if not course or course.is_deleted:
        raise Rejection("Missing course", "missing_parent", True)
    if actor.role != UserRole.admin and course.educator_id != actor.id:
        raise Rejection("Unauthorized course mutation", "forbidden")
    return course


def _author(session: Session, actor: User, tx: SyncTransactionIn, data: dict) -> None:
    if actor.role not in (UserRole.educator, UserRole.admin):
        raise Rejection("Unauthorized: Only educators can create or edit courses and modules", "forbidden")
    if tx.entity_type == "course":
        course = session.get(Course, tx.entity_id, with_for_update=True, populate_existing=True)
        if course:
            _course(session, actor, course.id)
        else:
            course = Course(id=tx.entity_id, educator_id=actor.id, description="")
        course.title = data["title"]
        course.description = data.get("description", course.description)
        session.add(course)
        return

    module = session.get(Module, tx.entity_id, with_for_update=True, populate_existing=True)
    parent = data.get("course_id", data.get("courseId"))
    course_id = _coerce_uuid(parent) if parent else (module.course_id if module else None)
    if not course_id or (module and module.course_id != course_id):
        raise Rejection("Invalid module course")
    _course(session, actor, course_id)
    if not module:
        module = Module(id=tx.entity_id, course_id=course_id, content="", order_index=0)
    module.title = data["title"]
    kind = data.get("content_type", data.get("type", "assignment" if tx.entity_type == "assignment" else "reading"))
    module.content_type = ContentType("reading" if kind == "text" else kind)
    module.content = data.get("content", module.content)
    module.order_index = int(data.get("order_index", data.get("sequenceOrder", module.order_index)))
    for field, alias in (("title_ar", "titleAr"), ("duration_minutes", "durationMinutes"),
                         ("points", "points"), ("quiz_schema", "quizSchema"),
                         ("assignment_schema", "assignmentSchema"), ("video_offline_text", "videoOfflineText")):
        if field in data or alias in data:
            setattr(module, field, data.get(field, data.get(alias)))
    if any(k in data for k in ("media_url", "videoUrl", "video_url", "audioUrl")):
        module.media_url = data.get("media_url") or data.get("videoUrl") or data.get("video_url") or data.get("audioUrl")
    if "due_date" in data or "dueDate" in data:
        due = data.get("due_date", data.get("dueDate"))
        if due and not isinstance(due, str):
            raise Rejection("Invalid due date")
        module.due_date = _to_naive_utc(datetime.fromisoformat(due.replace("Z", "+00:00")), get_naive_utc_now()) if due else None
    if any(value is not None and not isinstance(value, dict)
           for value in (module.quiz_schema, module.assignment_schema)):
        raise Rejection("Invalid module schema")
    session.add(module)
    mirror_assignment(session, module)


def _submission(session: Session, actor: User, tx: SyncTransactionIn, data: dict,
                client_time: datetime) -> tuple[Submission, str | None]:
    # Re-read after acquiring the row lock. A grade submitted while this request
    # waited must participate in the decision even if the session cached the row.
    sub = session.get(Submission, tx.entity_id, with_for_update=True, populate_existing=True)
    if tx.action.upper() == "GRADE_ASSIGNMENT" or "grade" in data:
        if actor.role != UserRole.educator:
            raise Rejection("Unauthorized: Only educators can grade (BR-4)", "forbidden")
        grade = GradePayload.model_validate(data)
        if not sub or sub.is_deleted:
            raise Rejection("Missing submission", "missing_submission", True)
        _course(session, actor, sub.assignment.course_id)
        reviewed_version = 1 if grade.version is None and tx.schema_version == 1 else grade.version
        if reviewed_version != sub.version:
            raise Rejection("Review the current submission before grading", "stale_grade")
        if sub.sync_status == SyncStatus.conflict:
            raise Rejection("Resolve submission conflict before grading", "unresolved")
        sub.grade = grade.grade
        sub.feedback = grade.feedback
        sub.sync_status = SyncStatus.synced
        return sub, None

    if actor.role != UserRole.student or (sub and sub.student_id != actor.id):
        raise Rejection("Unauthorized submission mutation", "forbidden")
    if tx.action.upper() == "DELETE":
        if not sub:
            raise Rejection("Missing submission", "missing_submission", True)
        if sub.grade is not None:
            raise Rejection("Cannot delete a graded submission (BR-4)", "graded")
        sub.is_deleted = True
        return sub, None

    incoming = SubmissionContentPayload.model_validate(data)
    assignment = session.get(Assignment, incoming.assignment_id)
    if not assignment or assignment.course.is_deleted:
        raise Rejection("Missing assignment", "missing_parent", True)
    files = [f.model_dump() for f in incoming.attachments]
    if not sub:
        # Preserve pre-existing arbitrary REST IDs, but never overwrite a second
        # submission with a different ID for the same student and assignment.
        if get_user_submission_for_assignment(session, incoming.assignment_id, actor.id):
            raise Rejection("Submission identity changed. Refresh the assignment.", "identity")
        sub = Submission(id=tx.entity_id, assignment_id=incoming.assignment_id, student_id=actor.id,
                         submitted_at=client_time, content=incoming.content, attachments=files,
                         sync_status=SyncStatus.synced, version=1)
        session.add(sub)
        return sub, None
    if sub.is_deleted or sub.assignment_id != incoming.assignment_id:
        raise Rejection("Invalid submission target", "identity")

    content = incoming.content
    conflict = None
    if sub.grade is not None:
        conflict = "graded"
    elif incoming.version < sub.version:
        merged, content = merge_submission_content(sub.content, content)
        if not merged or ("attachments" in data and files != (sub.attachments or [])):
            conflict = "version_conflict"
    elif tx.schema_version >= 2 and incoming.version > sub.version:
        raise Rejection("Invalid base version", "invalid_version")

    if conflict:
        sub.sync_status = SyncStatus.conflict
        sub.conflict_payload = data
        sub.resolution_status = sub.resolved_by = sub.resolved_at = sub.resolution_note = None
        return sub, conflict

    sub.content = content
    if "attachments" in data:
        sub.attachments = files
    sub.version += 1
    sub.submitted_at = client_time
    sub.sync_status = SyncStatus.synced
    sub.conflict_payload = None
    return sub, None

def _accepted(log: TransactionLog) -> SyncTransactionResult:
    files = log.payload.get("attachments", []) if log.entity_type == "submission" else []
    return SyncTransactionResult(
        transaction_id=log.id, status="accepted", server_sequence=log.server_sequence,
        synced_at=log.server_received_at, submission_version=log.applied_version,
        attachment_refs=[f["sha256"] for f in files or [] if isinstance(f, dict) and "sha256" in f],
    )


def _is_activity(tx: SyncTransactionIn) -> bool:
    return tx.entity_type in ("module_progress", "quiz_attempt") or (
        tx.entity_type == "module" and tx.action == "COMPLETE_MODULE"
    )


def _activity_modules(session: Session, actor: User, transactions: list[SyncTransactionIn],
                      existing: dict) -> dict[uuid.UUID, bool]:
    """Check every new student activity target in one read-only query.

    A target that another item in this batch writes is left out, so its
    per-item read sees that write. Other roles are rejected before the lookup.
    """
    if actor.role != UserRole.student:
        return {}
    written = {t.entity_id for t in transactions if not _is_activity(t)}
    return crud_sync.get_active_module_ids(session, (
        t.entity_id for t in transactions
        if _is_activity(t) and t.entity_id not in written and t.transaction_id not in existing
    ))


def _apply(session: Session, actor: User, tx: SyncTransactionIn, sequence: int,
           existing: TransactionLog | None,
           active_modules: dict[uuid.UUID, bool] | None = None) -> SyncTransactionResult:
    if not MIN_SUPPORTED_SCHEMA_VERSION <= tx.schema_version <= CURRENT_SCHEMA_VERSION:
        return SyncTransactionResult(transaction_id=tx.transaction_id, status="unsupported_schema_version",
                                     code="upgrade", error="Unsupported schema version")
    data = normalize_payload(tx.payload, tx.schema_version, tx.entity_type)
    if existing:
        if (existing.user_id, existing.entity_type, existing.entity_id, existing.action,
                existing.payload) != (actor.id, tx.entity_type, tx.entity_id, tx.action, data):
            raise Rejection("Transaction ID reused for a different mutation", "identity")
        return _accepted(existing)

    now = get_naive_utc_now()
    client_time = _to_naive_utc(tx.client_timestamp, now)
    version = None
    if tx.entity_type == "submission":
        sub, conflict = _submission(session, actor, tx, data, client_time)
        if conflict:
            return SyncTransactionResult(
                transaction_id=tx.transaction_id, status="rejected", code=conflict,
                error=("BR-6 Version Conflict" if conflict == "version_conflict"
                       else "Cannot modify an already graded submission (BR-4)"),
                server_content=sub.content, submission_version=sub.version,
            )
        version = sub.version
    elif _is_activity(tx):
        if actor.role != UserRole.student:
            raise Rejection("Unauthorized student activity", "forbidden")
        active = (active_modules or {}).get(tx.entity_id)
        if active is None:
            module = session.get(Module, tx.entity_id)
            active = bool(module and not module.course.is_deleted)
        if not active:
            raise Rejection("Missing module", "missing_parent", True)
        if tx.entity_type != "quiz_attempt" and not isinstance(data.get("isCompleted"), bool):
            raise Rejection("Invalid completion")
    elif tx.entity_type in ("course", "module", "assignment"):
        _author(session, actor, tx, data)
    elif tx.entity_type == "cohort_enrollment":
        if actor.role != UserRole.educator:
            raise Rejection("Unauthorized roster", "forbidden")
        _course(session, actor, _coerce_uuid(data.get("courseId")))
    else:
        raise Rejection("Unsupported entity", "unsupported_entity")

    log = TransactionLog(
        id=tx.transaction_id, user_id=actor.id, entity_type=tx.entity_type, entity_id=tx.entity_id,
        action=tx.action, payload=data, schema_version=tx.schema_version, server_sequence=sequence,
        applied_version=version, server_received_at=now, client_timestamp=client_time,
        synced_at=None if settings.CAMPUS_MODE else now,
    )
    session.add(log)
    session.flush()
    return _accepted(log)


def process_sync_batch(session: Session, user_id: uuid.UUID, batch: SyncBatchRequest) -> SyncBatchResponse:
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
    existing = crud_sync.get_transaction_logs_by_ids(session, ids)
    active_modules = _activity_modules(session, actor, transactions, existing)
    sequences = ServerSequenceGenerator(session, len(transactions))
    results = []
    for tx in transactions:
        try:
            with session.begin_nested():
                result = _apply(session, actor, tx, sequences.next(), existing.get(tx.transaction_id),
                                active_modules)
            if result.status == "accepted" and repeats[tx.transaction_id] > 1 and tx.transaction_id not in existing:
                existing[tx.transaction_id] = session.get(TransactionLog, tx.transaction_id)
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
