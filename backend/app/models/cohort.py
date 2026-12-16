"""Administrator-managed cohorts and durable change receipts."""

from datetime import datetime
from uuid import UUID

import sqlalchemy as sa
from sqlmodel import Field, SQLModel

from app.models.base import TimestampModel, get_naive_utc_now


class Cohort(TimestampModel, table=True):
    __table_args__ = (
        sa.UniqueConstraint("code", name="uq_cohort_code"),
        sa.CheckConstraint("status IN ('draft', 'active', 'archived')", name="ck_cohort_status"),
        sa.CheckConstraint("revision > 0", name="ck_cohort_revision"),
        sa.Index("ix_cohort_status_id", "status", "id"),
    )

    code: str
    name: str
    term: str
    program: str = ""
    status: str = "draft"
    revision: int = 1


class CohortMember(TimestampModel, table=True):
    __table_args__ = (
        sa.UniqueConstraint("cohort_id", "student_id", name="uq_cohortmember_student"),
        sa.CheckConstraint(
            "status IN ('active', 'suspended', 'completed', 'withdrawn')", name="ck_cohortmember_status",
        ),
        sa.Index("ix_cohortmember_student_status", "student_id", "status", "cohort_id"),
    )

    cohort_id: UUID = Field(foreign_key="cohort.id")
    student_id: UUID = Field(foreign_key="user.id")
    status: str = "active"


class CohortCourse(TimestampModel, table=True):
    __table_args__ = (
        sa.UniqueConstraint("cohort_id", "course_id", name="uq_cohortcourse_course"),
        sa.Index("ix_cohortcourse_course_enabled", "course_id", "enabled", "cohort_id"),
    )

    cohort_id: UUID = Field(foreign_key="cohort.id")
    course_id: UUID = Field(foreign_key="course.id")
    enabled: bool = True


class CohortReceipt(TimestampModel, table=True):
    """The primary key is the administrator's operation ID across retries."""

    actor_id: UUID = Field(foreign_key="user.id", index=True)
    digest: str
    result: dict = Field(sa_column=sa.Column(sa.JSON, nullable=False))


class FirstLogin(SQLModel, table=True):
    """Only newly provisioned accounts enter the pilot's mandatory password change.

    Keep legacy users with existing offline encryption keys out of this flow.
    """

    user_id: UUID = Field(foreign_key="user.id", primary_key=True, ondelete="CASCADE")
    created_at: datetime = Field(default_factory=get_naive_utc_now)
