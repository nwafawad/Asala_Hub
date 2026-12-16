"""Read-only projections for the admin directory, audit trail and dashboard."""
from __future__ import annotations

import uuid
from typing import List, Optional

from sqlalchemy import null
from sqlalchemy.orm import joinedload, load_only
from sqlmodel import Session, col, func, or_, select

from app.core.config import settings
from app.crud.enrollment import active_pairs, course_sources, student_courses
from app.models import AccountStatus, Assignment, Course, RefreshToken, Submission, SyncStatus, User, UserRole
from app.models.audit import AdminAuditEvent
from app.models.base import get_naive_utc_now
from app.schemas.admin import (
    AdminDashboardStats, AdminUserDetail, AdminUserRead, AuditEventRead,
    CourseBasicInfo, SubmissionBasicInfo,
)


def _directory_totals(session: Session, users: list[User]) -> dict[uuid.UUID, tuple[int, int]]:
    """Count once per page. Joining courses and submissions directly multiplies rows."""
    if not users:
        return {}
    ids = [u.id for u in users]
    active = col(Course.is_deleted).is_(False)
    # A NULL educator key holds the catalog total for admins and legacy mode.
    taught = dict(session.exec(
        select(Course.educator_id, func.count(Course.id))
        .where(active, col(Course.educator_id).in_(ids)).group_by(Course.educator_id)
        .union_all(select(null(), func.count(Course.id)).where(active))
    ).all())
    placed = {}
    if settings.COHORT_MODE != "off":
        pairs = active_pairs().subquery()
        placed = dict(session.exec(
            select(pairs.c.student_id, func.count()).where(pairs.c.student_id.in_(ids))
            .group_by(pairs.c.student_id)
        ).all())
    submitted = dict(session.exec(
        select(Submission.student_id, func.count(Submission.id))
        .where(col(Submission.is_deleted).is_(False), col(Submission.student_id).in_(ids))
        .group_by(Submission.student_id)
    ).all())
    def course_count(user):
        if user.role == UserRole.educator:
            return taught.get(user.id, 0)
        if user.role == UserRole.student and settings.COHORT_MODE != "off":
            return placed.get(user.id, 0)
        return taught[None]

    return {u.id: (course_count(u), submitted.get(u.id, 0)) for u in users}


def get_users_for_admin(
    session: Session,
    skip: int = 0,
    limit: int = 100,
    role: Optional[UserRole] = None,
    status_filter: Optional[AccountStatus] = None,
    search: Optional[str] = None,
) -> List[AdminUserRead]:
    """
    Retrieve user directory rows for admin view with search, filtering, and aggregate counts.
    """
    query = select(User).order_by(col(User.created_at).desc(), User.id)

    if role is not None:
        query = query.where(col(User.role) == role)
    if status_filter is not None:
        query = query.where(col(User.status) == status_filter)
    if search and search.strip():
        clean_search = search.strip().replace("/", "//").replace("%", "/%").replace("_", "/_")
        pattern = f"%{clean_search}%"
        query = query.where(
            or_(
                col(User.full_name).ilike(pattern, escape="/"),
                col(User.email).ilike(pattern, escape="/")
            )
        )

    users = session.exec(query.offset(skip).limit(limit)).all()
    results: List[AdminUserRead] = []

    counts = _directory_totals(session, users)
    for u in users:
        c_count, s_count = counts[u.id]
        user_status = getattr(u, 'status', AccountStatus.active)
        must_change = getattr(u, 'must_change_password', False)

        results.append(
            AdminUserRead(
                id=u.id,
                full_name=u.full_name,
                email=u.email,
                role=u.role,
                status=user_status,
                must_change_password=must_change,
                preferred_language=u.preferred_language,
                created_at=u.created_at,
                updated_at=u.updated_at,
                course_count=c_count,
                submission_count=s_count,
                pending_sync_count=0,
            )
        )

    return results


def get_user_detail_for_admin(session: Session, user_id: uuid.UUID) -> Optional[AdminUserDetail]:
    """
    Retrieve full user detail package for the account detail drawer.
    """
    u = session.get(User, user_id)
    if not u:
        return None

    course_count, submission_count = _directory_totals(session, [u])[u.id]

    courses = select(Course.id, Course.title).where(col(Course.is_deleted).is_(False))
    if u.role == UserRole.educator:
        courses = courses.where(Course.educator_id == u.id)
    elif u.role == UserRole.student and settings.COHORT_MODE != "off":
        courses = courses.where(col(Course.id).in_(student_courses(u.id)))
    courses_db = session.exec(courses.order_by(col(Course.created_at).desc(), Course.id).limit(5)).all()

    sources = {}
    if settings.COHORT_MODE != "off" and courses_db:
        sources = course_sources(session, u.id if u.role == UserRole.student else None, [c.id for c in courses_db])
    course_list = [CourseBasicInfo(id=c.id, title=c.title, cohorts=sources.get(c.id, [])) for c in courses_db]

    # Fetch recent submissions
    subs_db = session.exec(
        select(Submission)
        .where(col(Submission.student_id) == u.id, col(Submission.is_deleted) == False)
        .options(load_only(Submission.id, Submission.submitted_at, Submission.grade, Submission.sync_status),
                 joinedload(Submission.assignment).load_only(Assignment.title))
        .order_by(col(Submission.submitted_at).desc())
        .limit(5)
    ).all()

    sub_list = [
        SubmissionBasicInfo(
            id=s.id,
            assignment_title=s.assignment.title if s.assignment else "Assignment",
            submitted_at=s.submitted_at,
            sync_status=s.sync_status.value if hasattr(s.sync_status, "value") else str(s.sync_status),
            grade=s.grade,
        )
        for s in subs_db
    ]

    # Active session count
    now = get_naive_utc_now()
    session_count = session.exec(
        select(func.count(col(RefreshToken.id))).where(
            col(RefreshToken.user_id) == u.id,
            col(RefreshToken.is_revoked) == False,
            col(RefreshToken.expires_at) > now
        )
    ).first() or 0

    user_status = getattr(u, 'status', AccountStatus.active)
    must_change = getattr(u, 'must_change_password', False)

    return AdminUserDetail(
        id=u.id,
        full_name=u.full_name,
        email=u.email,
        role=u.role,
        status=user_status,
        must_change_password=must_change,
        preferred_language=u.preferred_language,
        created_at=u.created_at,
        updated_at=u.updated_at,
        course_count=course_count,
        submission_count=submission_count,
        pending_sync_count=0,
        courses=course_list,
        recent_submissions=sub_list,
        active_session_count=session_count,
    )


def get_recent_audit_events(session: Session, limit: int = 50) -> List[AuditEventRead]:
    """
    Retrieve recent administrative audit log entries.
    """
    events = session.exec(
        select(AdminAuditEvent)
        .options(joinedload(AdminAuditEvent.actor).load_only(User.full_name, User.email),
                 joinedload(AdminAuditEvent.target_user).load_only(User.full_name, User.email))
        .order_by(col(AdminAuditEvent.created_at).desc())
        .limit(limit)
    ).all()

    results: List[AuditEventRead] = []
    for e in events:
        actor = e.actor
        target = e.target_user

        results.append(
            AuditEventRead(
                id=e.id,
                actor_id=e.actor_id,
                actor_name=actor.full_name if actor else "Unknown Admin",
                actor_email=actor.email if actor else "system",
                action_type=e.action_type,
                target_user_id=e.target_user_id,
                target_user_name=target.full_name if target else None,
                target_user_email=target.email if target else None,
                created_at=e.created_at,
                metadata_json=e.metadata_json,
            )
        )

    return results


def get_dashboard_stats(session: Session) -> AdminDashboardStats:
    """
    Retrieve aggregate counts and statistics for the Admin Dashboard landing page.
    """
    pairs = active_pairs().subquery()
    placed = select(func.count(func.distinct(pairs.c.student_id))).scalar_subquery()
    students_count, educators_count, active_count, suspended_count, suspended_students, placed_students = session.exec(
        select(
            func.count().filter(User.role == UserRole.student),
            func.count().filter(User.role == UserRole.educator),
            func.count().filter(User.status == AccountStatus.active),
            func.count().filter(User.status == AccountStatus.suspended),
            func.count().filter(User.role == UserRole.student, User.status == AccountStatus.suspended),
            placed if settings.COHORT_MODE != "off" else null(),
        ).select_from(User)
    ).one()

    unresolved = session.exec(
        select(func.count(col(Submission.id))).where(
            col(Submission.sync_status) == SyncStatus.conflict,
            col(Submission.is_deleted) == False,
            or_(
                col(Submission.resolution_status) != "resolved",
                col(Submission.resolution_status) == None,
            ),
        )
    ).first() or 0

    pending_sync = session.exec(
        select(func.count(col(Submission.id))).where(
            col(Submission.sync_status) == SyncStatus.pending,
            col(Submission.is_deleted) == False,
        )
    ).first() or 0

    recent_audits = get_recent_audit_events(session, limit=10)

    return AdminDashboardStats(
        total_students=students_count,
        suspended_students=suspended_students,
        placed_students=placed_students or 0,
        unplaced_students=students_count - suspended_students - placed_students if placed_students is not None else 0,
        total_educators=educators_count,
        active_accounts=active_count,
        suspended_accounts=suspended_count,
        unresolved_conflicts=unresolved,
        pending_sync_items=pending_sync,
        recent_audit_events=recent_audits,
    )
