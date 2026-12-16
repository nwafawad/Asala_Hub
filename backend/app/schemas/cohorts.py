"""Contracts for explicit enrollment decisions. No client-supplied actor or names."""
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class CohortCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=150)
    code: str = Field(min_length=1, max_length=40)
    term: str = Field(min_length=1, max_length=80)
    program: str = Field(default="", max_length=120)

    @field_validator("code")
    @classmethod
    def normalized(cls, value):
        return value.upper()


class CohortEdit(CohortCreate):
    revision: int = Field(ge=1)


class CohortRead(CohortCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    status: str
    revision: int


class CohortChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cohort_id: UUID
    revision: int = Field(ge=1)
    status: Literal["active", "archived", "draft"] | None = None
    member_ids: list[UUID] = Field(default_factory=list, max_length=5000)
    member_status: Literal["active", "suspended", "completed", "withdrawn"] = "active"
    enable_courses: list[UUID] = Field(default_factory=list, max_length=500)
    disable_courses: list[UUID] = Field(default_factory=list, max_length=500)
    transfer_to: UUID | None = None

    @model_validator(mode="after")
    def valid_change(self):
        for ids in (self.member_ids, self.enable_courses, self.disable_courses):
            if len(ids) != len(set(ids)):
                raise ValueError("Repeated ID")
        if set(self.enable_courses).intersection(self.disable_courses):
            raise ValueError("Conflicting course changes")
        if self.transfer_to and (not self.member_ids or self.cohort_id == self.transfer_to
                                 or self.status or self.enable_courses or self.disable_courses
                                 or self.member_status != "active"):
            raise ValueError("Invalid transfer")
        if not any((self.member_ids, self.enable_courses, self.disable_courses, self.status)):
            raise ValueError("Empty change")
        return self


class ApplyCohortChange(BaseModel):
    change: CohortChange
    operation_id: UUID
    review_token: str = Field(pattern=r"^[0-9a-f]{64}$")
