from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal, Optional
from pydantic import BaseModel, Field, ConfigDict
from app.models.assignment import SyncStatus


class AssignmentCreate(BaseModel):
    """
    Schema for creating a new assignment inside a course.
    """
    title: str = Field(..., min_length=1, max_length=200, description="Assignment title")
    description: str = Field(default="", max_length=2000, description="Assignment instructions and summary")
    due_date: datetime = Field(..., description="Assignment due date")


class AssignmentUpdate(BaseModel):
    """
    Schema for updating an existing assignment.
    """
    title: Optional[str] = Field(default=None, min_length=1, max_length=200, description="Assignment title")
    description: Optional[str] = Field(default=None, max_length=2000, description="Assignment instructions and summary")
    due_date: Optional[datetime] = Field(default=None, description="Assignment due date")


class AssignmentRead(BaseModel):
    """
    Read-only schema representing an Assignment.
    """
    id: uuid.UUID
    course_id: uuid.UUID
    title: str
    description: str
    due_date: Optional[datetime]
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class GradeUpdate(BaseModel):
    """
    Schema for assigning or updating a grade on a submission.
    """
    grade: float = Field(..., ge=0.0, le=100.0, description="Grade percentage value (0.0 to 100.0)")
    version: int = Field(default=1, ge=1, description="Reviewed submission version")
    feedback: Optional[str] = Field(default=None, max_length=2000, description="Optional educator feedback")
    grade_status: Literal["graded", "needs_revision"] = Field(default="graded", description="Educator's verdict")


class SubmissionMetadata(BaseModel):
    """Lightweight poll response. Grades and feedback can change at the same version."""
    id: uuid.UUID
    version: int
    updated_at: datetime
    sync_status: SyncStatus
    student_name: str
    assignment_title: str


class SubmissionRead(BaseModel):
    """
    Read-only schema representing a student Submission.
    """
    id: uuid.UUID
    assignment_id: uuid.UUID
    assessment_generation: int = 0
    student_id: uuid.UUID
    content: str
    submitted_at: datetime
    sync_status: SyncStatus
    grade: Optional[float] = None
    feedback: Optional[str] = None
    # 'pending' (no grade), 'graded' or 'needs_revision'. Scored work stays locked (BR-4).
    grade_status: Optional[str] = None
    # Sequence of the accepted transaction behind the current answer. Receipts
    # for any other sequence do not describe this answer. Null: unknown.
    answer_sequence: Optional[int] = None
    attachments: Optional[list[dict]] = None
    student_name: Optional[str] = None
    assignment_title: Optional[str] = None
    version: int
    is_deleted: bool
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
