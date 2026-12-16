"""A complete per-account snapshot, independent of paginated course downloads."""
from hashlib import sha256
import json
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import Session, col, select

from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import require_role
from app.crud.enrollment import course_sources
from app.models import Course, User, UserRole
from app.services.cohorts import lock_placements

router = APIRouter(tags=["courses"])


class Source(BaseModel):
    id: UUID
    name: str


class CourseGrant(BaseModel):
    id: UUID
    educator_name: str
    cohorts: list[Source]


class CourseAccess(BaseModel):
    actor_id: UUID
    mode: str
    complete: bool
    revision: str
    courses: list[CourseGrant]


@router.get("/auth/me/course-access", response_model=CourseAccess)
def course_access(
    actor: User = Depends(require_role(UserRole.student, UserRole.educator)),
    session: Session = Depends(get_session),
):
    """Only enforced snapshots replace the client's open-catalog view."""
    rows = []
    if settings.COHORT_MODE == "enforce":
        lock_placements(session, shared=True)
        sources = {}
        query = select(Course.id, User.full_name).join(User, User.id == Course.educator_id).where(
            col(Course.is_deleted).is_(False)).order_by(Course.id)
        if actor.role == UserRole.student:
            sources = course_sources(session, actor.id)
            query = query.where(col(Course.id).in_(sources.keys()))
        else:
            query = query.where(Course.educator_id == actor.id)
        rows = [dict(id=str(cid), educator_name=name, cohorts=sources.get(cid, []))
                for cid, name in session.exec(query)]
    # Match JSON.stringify in the PWA, including Arabic titles. Field order is
    # explicit above and in course_sources so both sides hash the same bytes.
    canonical = json.dumps([str(actor.id), settings.COHORT_MODE, rows],
                           ensure_ascii=False, separators=(",", ":"))
    version = sha256(canonical.encode()).hexdigest()
    return dict(actor_id=actor.id, mode=settings.COHORT_MODE, complete=True, revision=version, courses=rows)
