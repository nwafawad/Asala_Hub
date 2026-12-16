"""Shared access scope for full hydration, grade polling and batched downloads."""

from uuid import UUID

from sqlalchemy import case, func
from sqlmodel import Session, select

from app.core.exceptions import PermissionDeniedError
from app.models import Assignment, Course, Module, Submission, User, UserRole


def _visible(actor: User, *columns):
    query = (
        select(
            Submission.id, Submission.version, Submission.updated_at, Submission.sync_status,
            User.full_name.label("student_name"), Assignment.title.label("assignment_title"),
            *columns,
        )
        .select_from(Submission)
        .join(Assignment, Submission.assignment_id == Assignment.id)
        .join(Course, Assignment.course_id == Course.id)
        .join(User, Submission.student_id == User.id)
        .where(Submission.is_deleted.is_(False), Course.is_deleted.is_(False))
        .order_by(Submission.id)
    )
    if actor.role == UserRole.student:
        return query.where(Submission.student_id == actor.id)
    if actor.role == UserRole.educator:
        return query.where(Course.educator_id == actor.id)
    raise PermissionDeniedError("You do not have permission to read submissions")


def submission_metadata(session: Session, actor: User, skip: int):
    # Never materialize answers, feedback or attachment JSON for an unchanged poll.
    return session.exec(_visible(actor).offset(skip).limit(200)).mappings().all()


def submission_details(session: Session, actor: User, *, skip: int = 0, ids: list[UUID] | None = None):
    query = _visible(
        actor, Submission.assignment_id, Submission.student_id, Submission.content,
        Submission.submitted_at, Submission.grade, Submission.feedback, Submission.attachments,
        Submission.is_deleted, Submission.created_at, Submission.answer_sequence,
        case((Submission.grade.is_(None), "pending"),
             else_=func.coalesce(Submission.grade_status, "graded")).label("grade_status"),
        func.coalesce(Module.assessment_generation, 0).label("assessment_generation"),
    ).outerjoin(Module, Module.id == Assignment.id)
    if ids is not None:
        query = query.where(Submission.id.in_(ids))
    else:
        query = query.offset(skip).limit(50)
    return session.exec(query).mappings().all()


def grade_updates(session: Session, actor: User, since):
    """Use the same history and deletion policy as grade polling."""
    rows = session.exec(_visible(actor, Submission.grade).where(
        Submission.grade.is_not(None), Submission.updated_at >= since))
    return [dict(id=str(row.id), grade=row.grade, updated_at=row.updated_at.isoformat()) for row in rows]
