"""Online administrative placement. Only reviewed changes may grant access."""

import csv
from collections import defaultdict
from io import StringIO
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, UploadFile
from pydantic import BaseModel
from sqlmodel import Session, col, func, or_, select

from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import require_admin
from app.core.exceptions import DomainException, ResourceNotFoundError
from app.models import AccountStatus, Cohort, CohortCourse, CohortMember, Course, User, UserRole
from app.schemas.cohorts import ApplyCohortChange, CohortChange, CohortCreate, CohortEdit, CohortRead
from app.services import cohorts

router = APIRouter(prefix="/admin", tags=["cohorts"])
Database = Annotated[Session, Depends(get_session)]
Offset = Annotated[int, Query(ge=0)]
Limit = Annotated[int, Query(ge=1, le=100)]


def require_cohort_admin(actor: User = Depends(require_admin)) -> User:
    if settings.COHORT_MODE == "off":
        raise ResourceNotFoundError("Cohort administration")
    return actor


Admin = Annotated[User, Depends(require_cohort_admin)]


class StudentSummary(BaseModel):
    id: UUID
    full_name: str
    email: str


class MemberRead(StudentSummary):
    status: str
    account_status: AccountStatus


class CourseSummary(BaseModel):
    id: UUID
    title: str
    educator_name: str


class MatchError(BaseModel):
    row: int
    reason: Literal["missing", "ambiguous", "duplicate", "suspended", "role", "existing"]


class ImportPreview(BaseModel):
    matched: list[StudentSummary]
    errors: list[MatchError]


class Impact(BaseModel):
    gained: int
    lost: int
    retained: int
    unplaced: int


class StudentImpact(BaseModel):
    id: UUID
    name: str
    gained: int
    lost: int
    retained: int
    unplaced: bool


class ChangePreview(Impact):
    review_token: str
    students: list[StudentImpact]


class ChangeResult(Impact):
    cohort_id: UUID
    revision: int


@router.get("/cohort-mode")
def cohort_mode(actor: User = Depends(require_admin)) -> dict[str, str]:
    return {"mode": settings.COHORT_MODE}


@router.get("/cohorts", response_model=list[CohortRead])
def list_cohorts(actor: Admin, session: Database, skip: Offset = 0, limit: Limit = 100):
    return session.exec(select(Cohort).order_by(Cohort.code, Cohort.id).offset(skip).limit(limit)).all()


@router.post("/cohorts", response_model=CohortRead, status_code=201)
def create_cohort(data: CohortCreate, actor: Admin, session: Database):
    return cohorts.create_cohort(session, actor, data)


def _cohort(session: Session, cohort_id: UUID) -> Cohort:
    group = session.get(Cohort, cohort_id)
    if not group:
        raise ResourceNotFoundError("Cohort")
    return group


@router.get("/cohorts/{cohort_id}", response_model=CohortRead)
def get_cohort(cohort_id: UUID, actor: Admin, session: Database):
    return _cohort(session, cohort_id)


@router.patch("/cohorts/{cohort_id}", response_model=CohortRead)
def edit_cohort(cohort_id: UUID, data: CohortEdit, actor: Admin, session: Database):
    return cohorts.edit_cohort(session, actor, cohort_id, data)


@router.get("/cohorts/{cohort_id}/members", response_model=list[MemberRead])
def list_members(cohort_id: UUID, actor: Admin, session: Database, skip: Offset = 0, limit: Limit = 100):
    _cohort(session, cohort_id)
    query = (
        select(User.id, User.full_name, User.email, CohortMember.status, col(User.status).label("account_status"))
        .join(CohortMember, CohortMember.student_id == User.id)
        .where(CohortMember.cohort_id == cohort_id)
        .order_by(User.full_name, User.id).offset(skip).limit(limit)
    )
    return session.exec(query).all()


def _courses():
    return (
        select(Course.id, Course.title, col(User.full_name).label("educator_name"))
        .join(User, User.id == Course.educator_id)
        .where(col(Course.is_deleted).is_(False))
        .order_by(Course.title, Course.id)
    )


@router.get("/cohort-courses", response_model=list[CourseSummary])
def available_courses(actor: Admin, session: Database, skip: Offset = 0, limit: Limit = 100,
                      search: str = Query(default="", max_length=200)):
    query = _courses()
    if search.strip():
        pattern = "%" + search.strip().replace("/", "//").replace("%", "/%").replace("_", "/_") + "%"
        query = query.where(or_(col(Course.title).ilike(pattern, escape="/"),
                                col(User.full_name).ilike(pattern, escape="/")))
    return session.exec(query.offset(skip).limit(limit)).all()


@router.get("/cohorts/{cohort_id}/courses", response_model=list[CourseSummary])
def linked_courses(cohort_id: UUID, actor: Admin, session: Database, skip: Offset = 0, limit: Limit = 100):
    _cohort(session, cohort_id)
    query = (
        _courses().join(CohortCourse, CohortCourse.course_id == Course.id)
        .where(CohortCourse.cohort_id == cohort_id, col(CohortCourse.enabled).is_(True))
    )
    return session.exec(query.offset(skip).limit(limit)).all()


def _addresses(file: UploadFile) -> list[str]:
    max_bytes = 2 * 1024 * 1024
    contents = file.file.read(max_bytes + 1)
    if len(contents) > max_bytes:
        raise DomainException("Roster CSV exceeds 2 MiB", 413)
    try:
        rows = csv.DictReader(StringIO(contents.decode("utf-8-sig")), strict=True)
        headers = [name.strip().lower() for name in rows.fieldnames or []]
        if "email" not in headers or len(set(headers)) != len(headers):
            raise DomainException("CSV requires unique headers including email", 422)
        rows.fieldnames = headers
        emails = []
        for row in rows:
            if len(emails) == 5000:
                raise DomainException("Roster CSV exceeds 5000 students", 422)
            value = (row.get("email") or "").strip().lower()
            if None in row or "\x00" in value:
                raise DomainException("Invalid roster row", 422)
            emails.append(value)
        return emails
    except (UnicodeDecodeError, csv.Error):
        raise DomainException("Expected a valid UTF-8 CSV file", 422) from None


@router.post("/cohorts/{cohort_id}/members/preview-import", response_model=ImportPreview)
def preview_import(cohort_id: UUID, file: UploadFile, actor: Admin, session: Database):
    """Match existing accounts in bounded batches. Row numbers start with the first data row."""
    _cohort(session, cohort_id)
    emails = _addresses(file)
    candidates = sorted(set(emails) - {""})
    lookup = defaultdict(list)
    for start in range(0, len(candidates), 500):
        query = (
            select(User.id, User.full_name, User.email, User.role, User.status,
                   col(CohortMember.status).label("membership_status"))
            .outerjoin(CohortMember, (CohortMember.student_id == User.id) & (CohortMember.cohort_id == cohort_id))
            .where(func.lower(User.email).in_(candidates[start:start + 500]))
        )
        for user in session.exec(query):
            lookup[user.email.lower()].append(user)

    seen = set()
    preview = ImportPreview(matched=[], errors=[])
    for number, email in enumerate(emails, start=1):
        matches = lookup[email]
        if email and email in seen:
            reason = "duplicate"
        elif not matches:
            reason = "missing"
        elif len(matches) != 1:
            reason = "ambiguous"
        elif matches[0].role != UserRole.student:
            reason = "role"
        elif matches[0].status != AccountStatus.active:
            reason = "suspended"
        elif matches[0].membership_status not in (None, "withdrawn"):
            reason = "existing"
        else:
            reason = None
            preview.matched.append(StudentSummary.model_validate(matches[0], from_attributes=True))
        if reason:
            preview.errors.append(MatchError(row=number, reason=reason))
        seen.add(email)
    return preview


@router.post("/cohort-changes/preview", response_model=ChangePreview)
def preview_change(data: CohortChange, actor: Admin, session: Database):
    return cohorts.preview(session, actor, data)


@router.post("/cohort-changes/apply", response_model=ChangeResult)
def apply_change(data: ApplyCohortChange, actor: Admin, session: Database):
    return cohorts.apply_change(session, actor, data.change, data.operation_id, data.review_token)
