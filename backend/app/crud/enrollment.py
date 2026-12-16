"""Shared, read-only enrollment queries. Callers decide when to enforce them."""
from uuid import UUID

from sqlmodel import Session, col, select

from app.models import AccountStatus, Cohort, CohortCourse, CohortMember, Course, User, UserRole


def _grants(*columns):
    """One row per qualifying membership and link, including overlapping paths."""
    return (
        select(*columns)
        .select_from(CohortMember)
        .join(User, User.id == CohortMember.student_id)
        .join(Cohort, Cohort.id == CohortMember.cohort_id)
        .join(CohortCourse, CohortCourse.cohort_id == Cohort.id)
        .join(Course, Course.id == CohortCourse.course_id)
        .where(
            User.role == UserRole.student,
            User.status == AccountStatus.active,
            CohortMember.status == "active",
            Cohort.status == "active",
            col(CohortCourse.enabled).is_(True),
            col(Course.is_deleted).is_(False),
        )
        .correlate(None)
    )


def active_pairs():
    """Count and paginate each student/course pair once, before joining other data."""
    return _grants(CohortMember.student_id, CohortCourse.course_id).distinct()


def student_courses(student_id: UUID):
    """Single-column select suitable for a course or module IN predicate."""
    return _grants(CohortCourse.course_id).where(CohortMember.student_id == student_id).distinct()


def has_access(session: Session, student_id: UUID, course_id: UUID) -> bool:
    grant = _grants(CohortCourse.course_id).where(
        CohortMember.student_id == student_id, CohortCourse.course_id == course_id
    )
    return session.exec(select(grant.exists())).one()


def course_sources(session: Session, student_id: UUID) -> dict[UUID, list[dict[str, str]]]:
    """Group current sources in a stable display order with one database query."""
    query = (
        _grants(CohortCourse.course_id, Cohort.id, Cohort.name)
        .where(CohortMember.student_id == student_id)
        .order_by(CohortCourse.course_id, Cohort.name, Cohort.id)
    )
    result: dict[UUID, list[dict[str, str]]] = {}
    for course_id, cohort_id, name in session.exec(query):
        result.setdefault(course_id, []).append({"id": str(cohort_id), "name": name})
    return result
