"""Submission decisions shared by REST and sync. Callers own the transaction."""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from datetime import datetime
from uuid import UUID

from sqlalchemy import text
from sqlmodel import Session, select

from app.core.config import settings
from app.core.exceptions import MutationRejected
from app.crud.enrollment import has_access
from app.models import Assignment, Course, Module, Submission, SyncStatus, TransactionLog, User, UserRole
from app.models.module import CurriculumDeletion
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


def merge_correction(base_text: str, server_text: str, client_text: str) -> tuple[bool, str]:
    """Three-way merge for an edit of text the server has since merged with another device's lines.

    The client edited `base_text`. Apply only those line edits to the server
    text, so lines the client replaced do not return and remote lines stay.
    Report ambiguity when a replaced line was changed or repeated on the server.
    """
    base, server, client = base_text.splitlines(), server_text.splitlines(), client_text.splitlines()
    if base == client:
        return True, server_text
    # Find one replacement interval in linear time. Its base lines must still
    # occur in order, once each. Never remove an intervening remote line.
    left = 0
    while left < min(len(base), len(client)) and base[left] == client[left]:
        left += 1
    right = 0
    while right < min(len(base), len(client)) - left and base[-right-1] == client[-right-1]:
        right += 1
    counts = Counter(server)
    positions = {line: i for i, line in enumerate(server)}
    if any(counts[line] != 1 for line in base):
        return False, ""
    indexes = [positions[line] for line in base]
    if any(a >= b for a, b in zip(indexes, indexes[1:])):
        return False, ""
    replaced = indexes[left:len(base) - right]
    added = client[left:len(client) - right]
    if replaced:
        start, end = replaced[0], replaced[-1] + 1
        if end - start != len(replaced):
            return False, ""
    else:
        start = end = indexes[left - 1] + 1 if left else 0
    if set(added) & (set(server) - set(base)):
        return False, ""
    return True, "\n".join(server[:start] + added + server[end:]) + ("\n" if server_text.endswith("\n") else "")


def _missing_assignment(session: Session, assignment_id: UUID) -> MutationRejected:
    # An ungraded module has no submission target, even if the module remains.
    if session.get(CurriculumDeletion, assignment_id) or session.get(Module, assignment_id):
        return MutationRejected("Assignment was removed", "deleted_parent", status_code=404)
    return MutationRejected("Missing assignment", "missing_parent", True, 404)


def _lock_parents(session: Session, assignment_id: UUID) -> Course:
    # Lock only the course in the join. Then recheck the assignment under its
    # own shared lock. Authoring batches can already hold either parent lock.
    course = session.exec(
        select(Course).join(Assignment).where(Assignment.id == assignment_id)
        .with_for_update(read=True, of=Course).execution_options(populate_existing=True)
    ).first()
    if not course:
        raise _missing_assignment(session, assignment_id)
    if course.is_deleted:
        raise MutationRejected("Course not found", "deleted_parent", status_code=404)
    assignment = session.get(Assignment, assignment_id, with_for_update={"read": True}, populate_existing=True)
    if not assignment or assignment.course_id != course.id:
        raise _missing_assignment(session, assignment_id)
    return course


def _locked(session: Session, submission_id: UUID) -> Submission | None:
    return session.get(Submission, submission_id, with_for_update=True, populate_existing=True)


def lock_student_pairs(session: Session, student_id: UUID, assignment_ids: set[UUID]) -> None:
    """Serialize absent rows by pair, even if two devices chose different IDs."""
    session.execute(text("""
        SELECT pg_advisory_xact_lock(32117, k)
        FROM (SELECT DISTINCT hashtext(pair) AS k FROM unnest(CAST(:pairs AS text[])) pair) pairs
        ORDER BY k
    """), {"pairs": [f"{student_id}/{aid}" for aid in assignment_ids]}).all()


def _student_target(session: Session, student_id: UUID, submission_id: UUID) -> UUID | None:
    # Read only routing information before locking. The owner is checked
    # again on the locked row in case another writer was creating it.
    target = session.exec(
        select(Submission.assignment_id, Submission.student_id).where(Submission.id == submission_id)
    ).first()
    if target and target.student_id != student_id:
        raise MutationRejected("Unauthorized submission mutation", "forbidden")
    return target.assignment_id if target else None


def answer_digest(sub: Submission) -> str:
    """Identify the exact answer: its text and the identity of every attachment."""
    files = [{key: f.get(key) for key in ("name", "type", "size", "sha256")} for f in sub.attachments or []]
    identity = [str(sub.student_id), str(sub.assignment_id), str(sub.id), sub.content, files, sub.is_deleted]
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def is_grade_action(tx: SyncTransactionIn, data: dict) -> bool:
    return tx.action == "GRADE_ASSIGNMENT" or (
        tx.schema_version < 3 and tx.action == "UPDATE" and "grade" in data
    )


def grade_submission(
    session: Session, actor: User, submission_id: UUID, grade: GradePayload | GradeUpdate,
    *, assignment_id: UUID | None = None, reviewed_answer: str | None = None,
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
    if reviewed_answer and answer_digest(sub) != reviewed_answer:
        # The revision matches but the answer differs. Never grade other work.
        raise MutationRejected("Reviewed answer differs from the stored answer", "diverged", status_code=409)
    sub.grade = grade.grade
    sub.feedback = grade.feedback
    # 'needs_revision' is a label on scored work. It does not reopen the answer (BR-4).
    sub.grade_status = grade.grade_status
    sub.sync_status = SyncStatus.synced
    sub.version += 1
    return sub


def replace_answer_by_review(
    sub: Submission, content: str, attachments: list[dict], *,
    grade: float | None = None, feedback: str | None = None, grade_status: str = "graded",
) -> None:
    """Install an answer a reviewer chose. Callers own the revision and transaction.

    A grade and its feedback assess one answer. Changing the answer drops them
    unless the reviewer supplies a grade in the same decision. Receipts for
    earlier transactions stop matching, since the lineage is now the reviewer's.
    """
    if content != sub.content or attachments != (sub.attachments or []):
        sub.grade = sub.feedback = sub.grade_status = None
        sub.answer_sequence = 0
    sub.content = content
    sub.attachments = attachments
    if grade is not None:
        sub.grade, sub.grade_status = grade, grade_status
        if feedback is not None:
            sub.feedback = feedback


def _merge_receipt(session: Session, sub: Submission) -> TransactionLog | None:
    """The accepted transaction behind the current revision, if the server merged it."""
    if not sub.merge_transaction_id:
        return None
    receipt = session.get(TransactionLog, sub.merge_transaction_id)
    return receipt if receipt and receipt.applied_version == sub.version else None


def _merge_stale(session: Session, sub: Submission, incoming: SubmissionContentPayload,
                 content: str) -> tuple[bool, str]:
    receipt = _merge_receipt(session, sub)
    if incoming.derived_from:
        # The device edited its own merged-away text before fetching the merge.
        # If that merge is no longer the latest revision, nothing places the edit.
        if (not receipt or incoming.derived_from != receipt.id
                or incoming.version != receipt.payload.get("version")):
            return False, ""
        return merge_correction(receipt.payload.get("content", ""), sub.content, content)
    if receipt:
        earlier = receipt.payload.get("content", "")
        # Without proof of derivation, a same-base edit that drops lines of the
        # merged text may be its correction. Silently adding it would keep both.
        if (content != earlier and incoming.version == receipt.payload.get("version")
                and not set(earlier.splitlines()) <= set(content.splitlines())):
            return False, ""
    return merge_submission_content(sub.content, content)


def _drops_merged_lines(session: Session, sub: Submission, content: str) -> bool:
    """Older clients advanced their revision before fetching the merged answer.

    Removing server-added lines in the next edit is ambiguous. Require review
    instead of silently restoring those lines or overwriting the other device.
    """
    receipt = _merge_receipt(session, sub)
    if not receipt:
        return False
    original = Counter(receipt.payload.get("content", "").splitlines())
    additions = Counter(sub.content.splitlines()) - original
    return not additions <= Counter(content.splitlines())


def apply_submission(
    session: Session, actor: User, tx: SyncTransactionIn, data: dict, client_time: datetime,
    sequence: int | None = None,
) -> tuple[Submission, str | None]:
    if is_grade_action(tx, data):
        grade = GradePayload.model_validate(data)
        if grade.version is None and tx.schema_version == 1:
            grade.version = 1
        return grade_submission(session, actor, tx.entity_id, grade, reviewed_answer=tx.reviewed_answer), None

    if "grade" in data:
        raise MutationRejected("Grade requires a grading action", "unsupported_action")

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
    course = _lock_parents(session, parent_id)
    if settings.COHORT_MODE == "enforce" and not has_access(session, actor.id, course.id):
        raise MutationRejected("Course enrollment required", "enrollment_required", status_code=403)
    if incoming:
        # The locked assignment cannot be retired while this write is in flight.
        # Client clocks may be wrong or the work may have been held offline.
        generation = session.exec(select(Module.assessment_generation).where(Module.id == parent_id)).first()
        if incoming.assessment_generation != (generation or 0):
            raise MutationRejected("Assignment was replaced. Review the new task.", "stale_assessment")
    if not existing_parent and session.get_bind().dialect.name == "postgresql":
        # FOR UPDATE cannot lock an absent row. Serialize first writes to this
        # student/assignment pair in a namespace separate from transaction IDs.
        lock_student_pairs(session, actor.id, {parent_id})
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
        if sub.is_deleted:
            raise MutationRejected("Submission was already deleted", "missing_submission")
        reviewed = data.get("version")
        if reviewed is None:
            raise MutationRejected("Missing reviewed submission version", "invalid_version")
        if type(reviewed) is not int or reviewed != sub.version:
            # Deleting a revision nobody reviewed could hide newer work.
            raise MutationRejected("Review the current submission before deleting", "stale_delete",
                                   status_code=409)
        sub.is_deleted = True
        sub.version += 1
        return sub, None

    files = [f.model_dump() for f in incoming.attachments]
    if not sub:
        if session.exec(select(Submission.id).where(
            Submission.assignment_id == incoming.assignment_id, Submission.student_id == actor.id
        )).first():
            # A deleted row still owns the pair. Restore it by its own ID.
            raise MutationRejected("Submission identity changed. Refresh the assignment.", "identity")
        if tx.schema_version >= 3 and incoming.version != 0:
            raise MutationRejected("Missing reviewed submission", "missing_submission", True)
        sub = Submission(id=tx.entity_id, assignment_id=incoming.assignment_id, student_id=actor.id,
                         submitted_at=client_time, content=incoming.content, attachments=files,
                         sync_status=SyncStatus.synced, version=1, answer_sequence=sequence)
        session.add(sub)
        return sub, None
    if sub.assignment_id != incoming.assignment_id:
        raise MutationRejected("Invalid submission target", "identity")
    if sub.is_deleted:
        # An independent offline first draft must never undo a deletion.
        if (tx.schema_version < 3 or incoming.version != sub.version or sub.grade is not None
                or sub.sync_status == SyncStatus.conflict):
            raise MutationRejected("Submission was deleted. Review the current state.", "invalid_version",
                                   status_code=409)
        sub.is_deleted = False
        sub.resolution_status = sub.resolved_by = sub.resolved_at = sub.resolution_note = None
        sub.content, sub.attachments = incoming.content, files
        sub.grade = sub.feedback = sub.grade_status = None
        sub.merge_transaction_id = sub.conflict_payload = sub.conflict_transaction_id = None
        sub.sync_status = SyncStatus.synced
        sub.answer_sequence = sequence
        sub.submitted_at = client_time
        sub.version += 1
        return sub, None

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
    elif (tx.schema_version < 3 and incoming.version == 1 and tx.action.startswith("CREATE")
          and (tx.schema_version == 1 or "attachments" in data or "version" not in tx.payload)):
        # A legacy browser queue used 1 for both the first write and the first
        # edit. With no proof of review, retain the alternative for an admin.
        conflict = "version_conflict"
    elif incoming.version < sub.version:
        merged, content = _merge_stale(session, sub, incoming, content)
        if not merged or ("attachments" in data and files != (sub.attachments or [])):
            conflict = "version_conflict"
    elif _drops_merged_lines(session, sub, content):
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

    sub.merge_transaction_id = tx.transaction_id if content != incoming.content else None
    sub.content = content
    if "attachments" in data:
        sub.attachments = files
    sub.answer_sequence = sequence
    sub.version += 1
    sub.submitted_at = client_time
    sub.sync_status = SyncStatus.synced
    sub.conflict_payload = sub.conflict_transaction_id = None
    return sub, None
