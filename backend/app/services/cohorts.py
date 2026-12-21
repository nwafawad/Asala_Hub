"""Project an enrollment change without writing. Commit only the reviewed outcome."""
from __future__ import annotations

from hashlib import sha256
import hmac
import json
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select

from app.core.config import settings
from app.core.exceptions import DomainException, PermissionDeniedError, ResourceConflictError, ResourceNotFoundError
from app.crud.admin import create_audit_event
from app.crud.enrollment import _grants
from app.models import (
    AccountStatus, AdminActionType, Cohort, CohortCourse, CohortMember, CohortReceipt,
    Course, User, UserRole,
)
from app.schemas.cohorts import CohortChange, CohortCreate, CohortEdit


def lock_placements(session: Session, *, shared: bool = False):
    """One authority per pilot. Concurrent student batches can share the lock.

    Acquire before course and submission locks. Rare administrative changes
    serialize so overlapping grants cannot race a transfer or a new answer.
    """
    if session.get_bind().dialect.name == "postgresql":
        fn = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
        session.execute(text(f"SELECT {fn}(17293, 10)"))


def _admin(actor: User):
    if actor.role != UserRole.admin or actor.status != AccountStatus.active:
        raise PermissionDeniedError()


def _audit(session, actor, **fields):
    create_audit_event(session, actor.id, AdminActionType.cohort_changed,
                       metadata_dict=fields, commit=False)


def _save_details(session, actor, row, previous):
    try:
        session.add(row)
        session.flush()
        _audit(session, actor, cohort_id=str(row.id), revision=row.revision,
               before=previous, after=row.model_dump(mode="json"))
        session.commit()
        return row
    except IntegrityError:
        session.rollback()
        raise ResourceConflictError("Cohort code already in use") from None


def create_cohort(session: Session, actor: User, data: CohortCreate):
    _admin(actor)
    return _save_details(session, actor, Cohort(**data.model_dump()), None)


def edit_cohort(session: Session, actor: User, cohort_id: UUID, data: CohortEdit):
    _admin(actor)
    lock_placements(session)
    row = _current(session, cohort_id, data.revision)
    previous = row.model_dump(mode="json")
    for key, value in data.model_dump(exclude={"revision"}).items():
        setattr(row, key, value)
    row.revision += 1
    return _save_details(session, actor, row, previous)


def _current(session, cohort_id, revision=None):
    row = session.get(Cohort, cohort_id, populate_existing=True)
    if not row:
        raise ResourceNotFoundError("Cohort")
    if revision is not None and row.revision != revision:
        raise ResourceConflictError("Review the current cohort revision")
    return row


def _members(session, group):
    return {m.student_id: m for m in session.exec(
        select(CohortMember).where(CohortMember.cohort_id == group.id)
        .execution_options(populate_existing=True)
    )}


def _links(session, group):
    return {link.course_id: link for link in session.exec(
        select(CohortCourse).where(CohortCourse.cohort_id == group.id)
        .execution_options(populate_existing=True)
    )}


def _json(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), default=str).encode()


def _project(session: Session, actor: User, change: CohortChange):
    group = _current(session, change.cohort_id, change.revision)
    target = _current(session, change.transfer_to) if change.transfer_to else None
    if target and (group.status != "active" or target.status != "active"):
        raise DomainException("Transfers require two active cohorts", 422)
    if change.status == "draft" and group.status != "archived":
        raise DomainException("Only archived groups can return to draft", 422)
    if group.status == "archived" and change.status not in ("active", "draft"):
        raise DomainException("Reactivate the cohort before editing it", 422)
    members, links = _members(session, group), _links(session, group)
    incoming = _members(session, target) if target else {}
    selected = set(change.member_ids)
    people = set(members) | selected if change.status or change.enable_courses or change.disable_courses else selected
    accounts = {row.id: row for row in session.exec(
        select(User.id, User.full_name, User.role, User.status).where(col(User.id).in_(people)))}
    students = {uid for uid, user in accounts.items() if user.role == UserRole.student}
    eligible = {uid for uid in students if accounts[uid].status == AccountStatus.active}
    if (change.member_status != "active" and selected - members.keys()) or (
        target and any(uid not in members or members[uid].status != "active" for uid in selected)
    ):
        raise DomainException("Missing source membership", 422)
    if (change.member_status == "active" and selected - eligible) or (
        change.member_status != "withdrawn" and selected - students
    ):
        raise DomainException("Choose eligible students", 422)

    enabled = {cid for cid, link in links.items() if link.enabled}
    added, removed = set(change.enable_courses), set(change.disable_courses)
    new_courses = (enabled | added) - removed
    dest = {cid for cid, link in _links(session, target).items() if link.enabled} if target else set()
    available = set(session.exec(select(Course.id).where(
        col(Course.id).in_(enabled | added | dest), col(Course.is_deleted).is_(False))))
    if added - available or removed - enabled:
        raise DomainException("Choose available courses", 422)
    new_status = change.status or group.status
    next_member = "withdrawn" if target else change.member_status
    active = {uid for uid, m in members.items() if m.status == "active"}
    after_members = ((active - selected) | (selected if next_member == "active" else set())) & eligible
    if change.status == "active" and (not after_members or not new_courses.intersection(available)):
        raise DomainException("Activation requires active students and courses", 422)

    before = {uid: set() for uid in people}
    after = {uid: set() for uid in people}
    for uid, cid, source in session.exec(
        _grants(CohortMember.student_id, CohortCourse.course_id, Cohort.id)
        .where(col(CohortMember.student_id).in_(people))
    ):
        before[uid].add(cid)
        if source != group.id:
            after[uid].add(cid)
    if new_status == "active":
        for uid in people & after_members:
            after[uid].update(new_courses & available)
    if target:
        for uid in selected:
            after[uid].update(dest & available)

    details = []
    signature = []
    for uid in sorted(people):
        old, new = before[uid], after[uid]
        user = accounts[uid]
        details.append(dict(id=str(uid), name=user.full_name, gained=len(new-old), lost=len(old-new),
                            retained=len(old & new), unplaced=not new and uid in eligible))
        signature.append((uid, user.full_name, user.role, user.status, sorted(old), sorted(new)))
    review = _json([actor.id, change.model_dump(mode="json"), target.revision if target else None, signature])
    result = {key: sum(person[key] for person in details) for key in ("gained", "lost", "retained", "unplaced")}
    result.update(students=details, review_token=hmac.new(settings.JWT_SECRET_KEY.encode(), review, sha256).hexdigest())
    return result, group, target, members, links, incoming


def preview(session: Session, actor: User, change: CohortChange):
    _admin(actor)
    return _project(session, actor, change)[0]


def apply_change(session: Session, actor: User, change: CohortChange, operation_id: UUID, review_token: str):
    _admin(actor)
    lock_placements(session)
    digest = sha256(_json([change.model_dump(mode="json"), review_token])).hexdigest()
    prior = session.get(CohortReceipt, operation_id)
    if prior:
        if prior.actor_id != actor.id or prior.digest != digest:
            raise ResourceConflictError("Operation ID already in use")
        return prior.result
    result, group, target, members, links, incoming = _project(session, actor, change)
    if not hmac.compare_digest(result.pop("review_token"), review_token):
        raise ResourceConflictError("Course access has changed. Review again")
    result.pop("students")
    previous = dict(status=group.status, members={}, courses={}, destination={})
    for uid in change.member_ids:
        previous["members"][str(uid)] = members[uid].status if uid in members else None
        member = members.get(uid) or CohortMember(cohort_id=group.id, student_id=uid)
        member.status = "withdrawn" if target else change.member_status
        session.add(member)
        if target:
            previous["destination"][str(uid)] = incoming[uid].status if uid in incoming else None
            new = incoming.get(uid) or CohortMember(cohort_id=target.id, student_id=uid)
            new.status = "active"
            session.add(new)
    for cid in change.enable_courses + change.disable_courses:
        previous["courses"][str(cid)] = links[cid].enabled if cid in links else None
        link = links.get(cid) or CohortCourse(cohort_id=group.id, course_id=cid)
        link.enabled = cid in change.enable_courses
        session.add(link)
    group.status = change.status or group.status
    group.revision += 1
    if target:
        target.revision += 1
    result.update(cohort_id=str(group.id), revision=group.revision)
    _audit(session, actor, operation_id=str(operation_id), before=previous,
           change=change.model_dump(mode="json"), result=result)
    session.add(CohortReceipt(id=operation_id, actor_id=actor.id, digest=digest, result=result))
    session.commit()
    return result
