"""
Assignment & Submission Grading API Routers.

Exposes REST endpoints for Assignment CRUD operations and dedicated submission grading.
Enforces Educator role and course ownership authorization rules.
"""

import uuid
import json
import asyncio
from typing import List, Optional
from fastapi import APIRouter, Depends, Header, Query, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlmodel import Session

from app.core.database import get_session
from app.core.exceptions import DomainException, ResourceNotFoundError, PermissionDeniedError
from app.models.base import get_naive_utc_now
from app.models import User, Course, Assignment, Submission, UserRole
from app.core.dependencies import (
    get_current_user,
    get_current_user_claims,
    get_token_from_request,
    require_role,
    get_valid_course,
    get_valid_course_for_educator,
)
from app.schemas.assignments import (
    AssignmentCreate,
    AssignmentUpdate,
    AssignmentRead,
    GradeUpdate,
    SubmissionMetadata,
    SubmissionRead,
)
from app.schemas.auth import UserAuthClaims
import app.crud.assignments as crud_assignments
from app.crud import submission_reads
from app.services import campus_delivery, submission_service

router = APIRouter(tags=["assignments"])


def _get_assignment_or_raise(
    session: Session, assignment_id: uuid.UUID, course_id: uuid.UUID, user_id: Optional[uuid.UUID] = None
) -> Assignment:
    """Fetch assignment by ID and course ID or raise ResourceNotFoundError/PermissionDeniedError."""
    load_course = user_id is not None
    assignment = crud_assignments.get_assignment_by_id_and_course(
        session, assignment_id, course_id, load_course=load_course
    )
    if not assignment:
        raise ResourceNotFoundError("Assignment", assignment_id)
    if user_id is not None and assignment.course.educator_id != user_id:
        raise PermissionDeniedError("You do not have permission to modify assignments in this course")
    return assignment


@router.post("/courses/{course_id}/assignments", response_model=AssignmentRead, status_code=status.HTTP_201_CREATED)
def create_assignment(
    assignment_in: AssignmentCreate,
    course: Course = Depends(get_valid_course_for_educator),
    session: Session = Depends(get_session)
) -> Assignment:
    """
    Create a new assignment for a course.
    Only the owning Educator of the parent course is authorized to create assignments.
    """
    return crud_assignments.create_assignment(session, assignment_in, course.id)


@router.get("/courses/{course_id}/assignments", response_model=List[AssignmentRead])
def list_assignments(
    course: Course = Depends(get_valid_course),
    skip: int = 0,
    limit: int = 100,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session)
) -> List[Assignment]:
    """
    List all assignments for a specific course.
    Users with current course access can list assignments.
    """
    return crud_assignments.get_assignments_by_course(session, course.id, skip=skip, limit=limit)


@router.get("/courses/{course_id}/assignments/{assignment_id}", response_model=AssignmentRead)
def get_assignment(
    assignment_id: uuid.UUID,
    course: Course = Depends(get_valid_course),
    session: Session = Depends(get_session)
) -> Assignment:
    """
    Get details of a single assignment.
    """
    return _get_assignment_or_raise(session, assignment_id, course.id)


@router.put("/courses/{course_id}/assignments/{assignment_id}", response_model=AssignmentRead)
def update_assignment(
    course_id: uuid.UUID,
    assignment_id: uuid.UUID,
    assignment_in: AssignmentUpdate,
    current_user: User = Depends(require_role(UserRole.educator)),
    session: Session = Depends(get_session)
) -> Assignment:
    """
    Update an assignment's title, description, or due date.
    Only the owning Educator of the parent course is authorized to update assignments.
    """
    assignment = _get_assignment_or_raise(session, assignment_id, course_id, current_user.id)
    return crud_assignments.update_assignment(session, assignment, assignment_in)


@router.delete("/courses/{course_id}/assignments/{assignment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_assignment(
    course_id: uuid.UUID,
    assignment_id: uuid.UUID,
    current_user: User = Depends(require_role(UserRole.educator)),
    session: Session = Depends(get_session)
) -> None:
    """
    Delete an assignment.
    Only the owning Educator of the parent course is authorized to delete assignments.
    Removes any mirrored module. Existing submissions block deletion.
    """
    assignment = _get_assignment_or_raise(session, assignment_id, course_id, current_user.id)
    crud_assignments.delete_assignment(session, assignment)
    return None


@router.put("/assignments/{assignment_id}/submissions/{submission_id}/grade", response_model=SubmissionRead)
def grade_submission(
    assignment_id: uuid.UUID,
    submission_id: uuid.UUID,
    grade_in: GradeUpdate,
    current_user: User = Depends(require_role(UserRole.educator)),
    session: Session = Depends(get_session)
) -> Submission:
    """
    Dedicated grading endpoint for assigning or updating a grade on a student submission.
    Requires Educator role and ownership of the parent course.
    """
    submission = submission_service.grade_submission(
        session, current_user, submission_id, grade_in, assignment_id=assignment_id
    )
    campus_delivery.record_rest_grade(session, current_user, submission, grade_in)
    session.commit()
    session.refresh(submission)
    return submission


def _authorized_read(session: Session, claims: UserAuthClaims, x_asala_actor: str | None, read):
    """Authenticate, check the role and read in one worker, then free the connection.

    Authentication in a separate dependency would hold a pooled connection while
    this handler waits for another worker, exhausting the pool under polling
    bursts (same approach as /sync). Rows are materialised before release.
    """
    try:
        user = get_current_user(claims=claims, x_asala_actor=x_asala_actor, session=session)
        require_role(UserRole.student, UserRole.educator)(user)
        return read(user)
    finally:
        if session.in_transaction():
            session.rollback()


@router.get("/assignments/my-submissions", response_model=List[SubmissionRead])
def list_visible_submissions(
    session: Session = Depends(get_session),
    claims: UserAuthClaims = Depends(get_current_user_claims),
    x_asala_actor: Optional[str] = Header(default=None),
    skip: int = Query(0, ge=0),
):
    return _authorized_read(
        session, claims, x_asala_actor,
        lambda user: submission_reads.submission_details(session, user, skip=skip),
    )


@router.get("/assignments/my-submissions/metadata", response_model=List[SubmissionMetadata])
def list_submission_metadata(
    session: Session = Depends(get_session),
    claims: UserAuthClaims = Depends(get_current_user_claims),
    x_asala_actor: Optional[str] = Header(default=None),
    skip: int = Query(0, ge=0),
):
    """Read up to 200 change markers, including updates that only change a grade."""
    return _authorized_read(
        session, claims, x_asala_actor,
        lambda user: submission_reads.submission_metadata(session, user, skip),
    )


@router.get("/assignments/my-submissions/batch", response_model=List[SubmissionRead])
def download_visible_submissions(
    ids: List[uuid.UUID] = Query(..., min_length=1, max_length=10),
    session: Session = Depends(get_session),
    claims: UserAuthClaims = Depends(get_current_user_claims),
    x_asala_actor: Optional[str] = Header(default=None),
):
    """Check current visibility again, omitting unavailable IDs from the result."""
    return _authorized_read(
        session, claims, x_asala_actor,
        lambda user: submission_reads.submission_details(session, user, ids=ids),
    )


@router.get("/assignments/my-submissions-stream")
async def stream_my_submissions_grades(
    current_user: User = Depends(require_role(UserRole.student)),
    session: Session = Depends(get_session),
    token: str = Depends(get_token_from_request),
):
    """Personal grade history survives withdrawal. Stop on account suspension."""
    bind = session.get_bind()
    session.rollback()

    def read_updates(since):
        # Do not reserve a pool connection between heartbeats.
        # Decode again on each heartbeat so the stream cannot outlive its token.
        claims = get_current_user_claims(token)
        with Session(bind) as reader:
            actor = get_current_user(claims=claims, x_asala_actor=None, session=reader)
            require_role(UserRole.student)(actor)
            return submission_reads.grade_updates(reader, actor, since)

    async def event_generator():
        last_check = get_naive_utc_now()
        while True:
            started = get_naive_utc_now()
            try:
                data = await run_in_threadpool(read_updates, last_check)
            except DomainException:
                return
            if data:
                yield f"event: grade_update\ndata: {json.dumps(data)}\n\n"
            last_check = started
            yield f"event: heartbeat\ndata: {json.dumps({'status': 'alive'})}\n\n"
            await asyncio.sleep(15)

    return StreamingResponse(event_generator(), media_type="text/event-stream")
