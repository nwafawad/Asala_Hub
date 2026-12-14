"""Submission decisions shared by REST and sync. Callers own the transaction."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import text
from sqlmodel import Session, select

from app.core.exceptions import MutationRejected
from app.crud.assignments import get_user_submission_for_assignment
from app.models import Assignment, Course, Submission, SyncStatus, User, UserRole
from app.schemas.assignments import GradeUpdate
from app.schemas.sync import GradePayload, SubmissionContentPayload, SyncTransactionIn


def merge_submission_content(server_text: str, client_text: str) -> tuple[bool, str]:
    """Merge distinct lines conservatively without treating '10' as a prefix of '100'."""
    if server_text == client_text or not client_text:
        return True, server_text
    if not server_text:
        return True, client_text

    server = server_text.splitlines()
    client = client_text.splitlines()
    if len(server) == len(client) == 1 and server != client:
        return False, ""

    # A repeated key with different values is ambiguous without a common base.
    keys: dict[str, set[str]] = {}
    for line in server:
        key, sep, _ = line.partition(":")
        if sep and key.strip():
            keys.setdefault(key.strip(), set()).add(line.strip())
    for line in client:
        key, sep, _ = line.partition(":")
        if sep and key.strip() in keys and keys[key.strip()] != {line.strip()}:
            return False, ""

    # Only accept complete-line extensions, preserving formatting and repetitions.
    if client[:len(server)] == server:
        return True, client_text
    if server[:len(client)] == client:
        return True, server_text
    if client_text.startswith(server_text) or server_text.startswith(client_text):
        return False, ""
    seen = set(server)
    return True, "\n".join(server + [line for line in client if line not in seen]) + "\n"


def _lock_parents(session: Session, assignment_id: UUID) -> Course:
    # Lock only the course in the join. Then recheck the assignment under its
    # own shared lock. Authoring batches can already hold either parent lock.
    course = session.exec(
        select(Course).join(Assignment).where(Assignment.id == assignment_id)
        .with_for_update(read=True, of=Course).execution_options(populate_existing=True)
    ).first()
    if not course:
        raise MutationRejected("Missing assignment", "missing_parent", True, 404)
    if course.is_deleted:
        raise MutationRejected("Course not found", "deleted_parent", status_code=404)
    assignment = session.get(Assignment, assignment_id, with_for_update={"read": True}, populate_existing=True)
    if not assignment or assignment.course_id != course.id:
        raise MutationRejected("Missing assignment", "missing_parent", True, 404)
    return course


def _locked(session: Session, submission_id: UUID) -> Submission | None:
    return session.get(Submission, submission_id, with_for_update=True, populate_existing=True)


def _student_target(session: Session, student_id: UUID, submission_id: UUID) -> UUID | None:
    # Read only routing information before locking. The owner is checked
    # again on the locked row in case another writer was creating it.
    target = session.exec(
        select(Submission.assignment_id, Submission.student_id).where(Submission.id == submission_id)
    ).first()
    if target and target.student_id != student_id:
        raise MutationRejected("Unauthorized submission mutation", "forbidden")
    return target.assignment_id if target else None


def grade_submission(
    session: Session, actor: User, submission_id: UUID, grade: GradePayload | GradeUpdate,
    *, assignment_id: UUID | None = None,
) -> Submission:
    if actor.role != UserRole.educator:
        raise MutationRejected("Unauthorized: Only educators can grade (BR-4)", "forbidden", status_code=403)
    parent_id = session.exec(
        select(Submission.assignment_id).where(Submission.id == submission_id, Submission.is_deleted == False)
    ).first()
    if not parent_id or (assignment_id is not None and parent_id != assignment_id):
        raise MutationRejected("Submission not found", "missing_submission", True, 404)
    course = _lock_parents(session, parent_id)
    sub = _locked(session, submission_id)
    if not sub or sub.is_deleted or sub.assignment_id != parent_id:
        raise MutationRejected("Submission not found", "missing_submission", True, 404)
    if course.educator_id != actor.id:
        raise MutationRejected("Unauthorized course mutation", "forbidden", status_code=403)
    if grade.version != sub.version:
        raise MutationRejected("Review the current submission before grading", "stale_grade", status_code=409)
    if sub.sync_status == SyncStatus.conflict:
        raise MutationRejected("Resolve submission conflict before grading", "unresolved", status_code=409)
    sub.grade = grade.grade
    sub.feedback = grade.feedback
    sub.sync_status = SyncStatus.synced
    sub.version += 1
    return sub


def apply_submission(
    session: Session, actor: User, tx: SyncTransactionIn, data: dict, client_time: datetime,
) -> tuple[Submission, str | None]:
    if tx.action.upper() == "GRADE_ASSIGNMENT" or "grade" in data:
        grade = GradePayload.model_validate(data)
        if grade.version is None and tx.schema_version == 1:
            grade.version = 1
        return grade_submission(session, actor, tx.entity_id, grade), None

    if actor.role != UserRole.student:
        raise MutationRejected("Unauthorized submission mutation", "forbidden")
    existing_parent = _student_target(session, actor.id, tx.entity_id)
    incoming = None if tx.action.upper() == "DELETE" else SubmissionContentPayload.model_validate(data)
    if incoming and tx.schema_version < 3 and incoming.version == 0:
        raise MutationRejected("Invalid base version", "invalid_version")
    if existing_parent and incoming and incoming.assignment_id != existing_parent:
        raise MutationRejected("Invalid submission target", "identity")
    parent_id = incoming.assignment_id if incoming else existing_parent
    if not parent_id:
        raise MutationRejected("Missing submission", "missing_submission", True)
    _lock_parents(session, parent_id)
    if not existing_parent and session.get_bind().dialect.name == "postgresql":
        # FOR UPDATE cannot lock an absent row. Serialize first writes to this
        # student/assignment pair in a namespace separate from transaction IDs.
        session.execute(text("SELECT pg_advisory_xact_lock(32117, hashtext(:pair))"),
                        {"pair": f"{actor.id}/{parent_id}"})
    sub = _locked(session, tx.entity_id)
    if sub and sub.student_id != actor.id:
        raise MutationRejected("Unauthorized submission mutation", "forbidden")
    if incoming is None:
        if not sub or sub.assignment_id != parent_id:
            raise MutationRejected("Missing submission", "missing_submission", True)
        if sub.grade is not None:
            raise MutationRejected("Cannot delete a graded submission (BR-4)", "graded")
        if sub.sync_status == SyncStatus.conflict:
            raise MutationRejected("Resolve submission conflict before deletion", "unresolved")
        sub.is_deleted = True
        return sub, None

    files = [f.model_dump() for f in incoming.attachments]
    if not sub:
        if get_user_submission_for_assignment(session, incoming.assignment_id, actor.id):
            raise MutationRejected("Submission identity changed. Refresh the assignment.", "identity")
        if tx.schema_version >= 3 and incoming.version != 0:
            raise MutationRejected("Missing reviewed submission", "missing_submission", True)
        sub = Submission(id=tx.entity_id, assignment_id=incoming.assignment_id, student_id=actor.id,
                         submitted_at=client_time, content=incoming.content, attachments=files,
                         sync_status=SyncStatus.synced, version=1)
        session.add(sub)
        return sub, None
    if sub.is_deleted or sub.assignment_id != incoming.assignment_id:
        raise MutationRejected("Invalid submission target", "identity")

    content = incoming.content
    conflict = None
    if sub.grade is not None:
        conflict = "graded"
    elif tx.schema_version >= 2 and incoming.version > sub.version:
        raise MutationRejected("Invalid base version", "invalid_version")
    elif incoming.version == 0 or sub.sync_status == SyncStatus.conflict:
        # A current version does not authorize discarding a pending candidate.
        # Sync records this edit as another immutable rejection for review.
        conflict = "version_conflict"
    elif incoming.version < sub.version:
        merged, content = merge_submission_content(sub.content, content)
        if not merged or ("attachments" in data and files != (sub.attachments or [])):
            conflict = "version_conflict"

    if conflict:
        # A pre-v3 candidate has no separate receipt. Keep its only copy
        # available for resolution while sync stores the new rejection.
        if sub.sync_status == SyncStatus.conflict and sub.conflict_transaction_id is None:
            return sub, conflict
        sub.sync_status = SyncStatus.conflict
        sub.conflict_payload = data
        sub.conflict_transaction_id = tx.transaction_id
        sub.resolution_status = sub.resolved_by = sub.resolved_at = sub.resolution_note = None
        return sub, conflict

    sub.content = content
    if "attachments" in data:
        sub.attachments = files
    sub.version += 1
    sub.submitted_at = client_time
    sub.sync_status = SyncStatus.synced
    sub.conflict_payload = sub.conflict_transaction_id = None
    return sub, None
