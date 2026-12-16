"""
Course API Routers.

Exposes endpoints for creating, list-reading, detail-reading, updating,
and deleting Courses. Enforces role checking and course ownership.
"""

import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, Query, status
from sqlmodel import Session, col, select
from app.core.config import settings
from app.core.exceptions import PermissionDeniedError, ResourceConflictError, ResourceNotFoundError, RosterDisabledError
from app.crud.enrollment import course_roster
from app.models import CohortCourse
from app.services.cohorts import lock_placements

from app.core.database import get_session
from app.models import User, Course, UserRole
from app.core.dependencies import (
    get_current_user,
    get_valid_course,
    require_role,
    get_valid_course_for_educator,
)
from app.schemas.courses import (
    CourseCreate,
    CourseUpdate,
    CourseRead,
    CourseReadWithModules,
    CourseRoster,
)
import app.crud.courses as crud_courses

router = APIRouter(prefix="/courses", tags=["courses"])


@router.post("/", response_model=CourseRead, status_code=status.HTTP_201_CREATED)
def create_course(
    course_in: CourseCreate,
    current_user: User = Depends(require_role(UserRole.educator)),
    session: Session = Depends(get_session)
) -> Course:
    """
    Create a new course.
    Only authenticated users with the educator role are authorized to create courses.
    """
    return crud_courses.create_course(session, course_in, current_user.id)


@router.get("/", response_model=List[CourseRead])
def list_courses(
    skip: int = 0,
    limit: int = 100,
    educator_id: Optional[uuid.UUID] = None,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session)
) -> List[Course]:
    """
    List courses visible to the current account.
    Optional query parameter `educator_id` filters courses owned by a specific educator.
    """
    student_id = None
    if settings.COHORT_MODE == "enforce":
        if current_user.role == UserRole.student:
            student_id = current_user.id
        elif current_user.role == UserRole.educator:
            if educator_id and educator_id != current_user.id:
                return []
            educator_id = current_user.id
    return crud_courses.get_courses(session, skip=skip, limit=limit, educator_id=educator_id, student_id=student_id)


@router.get("/{course_id}", response_model=CourseReadWithModules)
def get_course(course: Course = Depends(get_valid_course)) -> CourseReadWithModules:
    """Only materialize the nested lesson bodies after the access check."""
    return CourseReadWithModules.model_validate(course)


@router.get("/{course_id}/roster", response_model=CourseRoster)
def get_course_roster(
    course_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
    search: Optional[str] = Query(None, max_length=200),
    cohort_id: Optional[uuid.UUID] = None,
    skip: int = Query(0, ge=0, le=2**63 - 101),
    limit: int = Query(100, ge=1, le=100),
):
    """The open catalog in preparation mode never implies permission to read a class list."""
    if settings.COHORT_MODE == "off":
        raise RosterDisabledError()
    if current_user.role not in (UserRole.admin, UserRole.educator):
        raise PermissionDeniedError()
    lock_placements(session, shared=True)
    course = crud_courses.get_course_by_id(session, course_id)
    if not course:
        raise ResourceNotFoundError("Course")
    if current_user.role == UserRole.educator and course.educator_id != current_user.id:
        raise PermissionDeniedError()
    return course_roster(session, course_id, search, cohort_id, skip, limit)


@router.put("/{course_id}", response_model=CourseRead)
def update_course(
    course_in: CourseUpdate,
    course: Course = Depends(get_valid_course_for_educator),
    session: Session = Depends(get_session)
) -> Course:
    """
    Update a course's title or description.
    Only the owning educator of the course is authorized to modify it.
    """
    return crud_courses.update_course(session, course, course_in)


@router.delete("/{course_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_course(
    course: Course = Depends(get_valid_course_for_educator),
    session: Session = Depends(get_session)
) -> None:
    """
    Delete a course.
    Only the owning educator of the course is authorized to delete it.
    """
    if settings.COHORT_MODE != "off":
        lock_placements(session)
        linked = session.exec(select(CohortCourse.id).where(
            CohortCourse.course_id == course.id, col(CohortCourse.enabled).is_(True))).first()
        if linked:
            raise ResourceConflictError("Unlink this course from its cohorts before deleting it")
    crud_courses.delete_course(session, course)
    return None
