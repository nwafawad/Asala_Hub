"""Shared, read-only enrollment queries. Callers decide when to enforce them."""
from hashlib import sha256
import json
from uuid import UUID

from sqlalchemy import Text, case, cast
from sqlmodel import Session, col, func, or_, select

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


def course_sources(session: Session, student_id: UUID | None, course_ids: list[UUID] | None = None) -> dict[UUID, list[dict[str, str]]]:
    """Group current sources in a stable display order with one database query."""
    if student_id is not None:
        query = _grants(CohortCourse.course_id, Cohort.id, Cohort.name).where(CohortMember.student_id == student_id)
    else:
        query = _linked_cohorts(CohortCourse.course_id, Cohort.id, Cohort.name)
    if course_ids is not None:
        query = query.where(col(CohortCourse.course_id).in_(course_ids))
    query = query.order_by(CohortCourse.course_id, Cohort.name, Cohort.id)
    result: dict[UUID, list[dict[str, str]]] = {}
    for course_id, cohort_id, name in session.exec(query):
        result.setdefault(course_id, []).append({"id": str(cohort_id), "name": name})
    return result


def _linked_cohorts(*columns):
    """Include empty classes in the filter without exposing unrelated cohorts."""
    return (
        select(*columns).select_from(CohortCourse)
        .join(Cohort, Cohort.id == CohortCourse.cohort_id)
        .join(Course, Course.id == CohortCourse.course_id)
        .where(Cohort.status == "active", col(CohortCourse.enabled).is_(True), col(Course.is_deleted).is_(False))
    )


def course_roster(session: Session, course_id: UUID, search: str | None, cohort_id: UUID | None,
                  skip: int, limit: int):
    """Rank filtered identities together with all their sources in this course."""
    labels = session.exec(
        _linked_cohorts(Cohort.id, Cohort.name, Cohort.code, Cohort.term).where(CohortCourse.course_id == course_id)
        .order_by(Cohort.name, Cohort.id)
    ).all()
    cohorts = [dict(id=cid, name=name, code=code, term=term) for cid, name, code, term in labels]
    eligible = _grants(User.id).where(CohortCourse.course_id == course_id)
    if cohort_id is not None:
        eligible = eligible.where(Cohort.id == cohort_id)
    if search and search.strip():
        term = search.strip().replace("/", "//").replace("%", "/%").replace("_", "/_")
        eligible = eligible.where(or_(
            col(User.full_name).ilike(f"%{term}%", escape="/"),
            col(User.email).ilike(f"%{term}%", escape="/"),
        ))

    # Rank by identity *before* paging. All sources for a learner have one
    # rank. A single statement also keeps the revision and page consistent
    # if a student is suspended during a read.
    grants = _grants(
        User.id.label("student_id"), User.full_name, User.email,
        Cohort.id.label("source"), Cohort.name.label("source_name"),
        func.dense_rank().over(order_by=(User.full_name, User.id)).label("position"),
    ).where(CohortCourse.course_id == course_id)
    if cohort_id is not None or (search and search.strip()):
        grants = grants.where(col(User.id).in_(eligible))
    ranked = grants.subquery().c
    on_page = ranked.position.between(skip + 1, skip + limit)
    # Bind the revision to visible fields only. Password and preference changes
    # must not interrupt paging. Hash off-page identities in PostgreSQL.
    if session.get_bind().dialect.name == "postgresql":
        profile = cast(func.json_build_array(ranked.full_name, ranked.email), Text)
        fingerprint = func.sha256(func.convert_to(profile, "UTF8"))
    else:
        fingerprint = func.json_array(ranked.full_name, ranked.email)
    rows = select(
        ranked.student_id, fingerprint, ranked.source, ranked.position,
        case((on_page, ranked.full_name)), case((on_page, ranked.email)),
    ).order_by(ranked.position, ranked.source_name, ranked.source)

    digest = sha256(json.dumps([course_id, cohorts], default=str).encode())
    total = 0
    students = {}
    for uid, profile, source, position, name, email in session.exec(rows).yield_per(512):
        total = position
        digest.update(uid.bytes + source.bytes)
        digest.update(profile.encode() if isinstance(profile, str) else profile)
        if name is not None:
            student = students.setdefault(uid, dict(student_id=uid, full_name=name, email=email, cohort_ids=[]))
            student["cohort_ids"].append(source)
    return dict(course_id=course_id, revision=digest.hexdigest(), total=total,
                cohorts=cohorts, students=list(students.values()))
