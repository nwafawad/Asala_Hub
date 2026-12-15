from __future__ import annotations

import uuid
import base64
import hashlib
from datetime import datetime
from typing import List, Optional, Dict, Any, Literal
from pydantic import BaseModel, Field, field_validator, model_validator


CURRENT_SCHEMA_VERSION = 4
MIN_SUPPORTED_SCHEMA_VERSION = 1
GradeStatus = Literal["graded", "needs_revision"]


def _coerce_uuid(val: Any) -> uuid.UUID:
    if isinstance(val, uuid.UUID):
        return val
    val_str = str(val).strip()
    try:
        return uuid.UUID(val_str)
    except Exception:
        # Fallback to deterministic UUID v5 if non-hex string ID (e.g. "mod-123", "course-cs101")
        return uuid.uuid5(uuid.NAMESPACE_DNS, val_str)


MAX_FILE_BYTES = 10 * 1024 * 1024


class SubmissionFile(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    type: str = Field(default="", max_length=255)
    size: int = Field(ge=0, le=MAX_FILE_BYTES)
    data: str = Field(max_length=4 * ((MAX_FILE_BYTES + 2) // 3))
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def validate_content(self):
        raw = base64.b64decode(self.data, validate=True)
        if len(raw) != self.size or hashlib.sha256(raw).hexdigest() != self.sha256:
            raise ValueError("Attachment does not match its receipt")
        return self


class SubmissionContentPayload(BaseModel):
    """
    Student-facing payload schema for submitting or updating assignment content.
    Does NOT contain a grade field, preventing clients from smuggling grade modifications (BR-4).
    """
    assignment_id: uuid.UUID
    assessment_generation: int = Field(default=0, ge=0, strict=True)
    content: str = ""
    version: int = Field(ge=0, description="0 creates only, positive versions identify reviewed work")
    attachments: list[SubmissionFile] = Field(default_factory=list, max_length=20)
    # Transaction whose text this edit builds on when the device has not yet
    # fetched the server's merge of that transaction.
    derived_from: Optional[uuid.UUID] = None

    @field_validator("attachments")
    @classmethod
    def limit_attachments(cls, files):
        if sum(f.size for f in files) > MAX_FILE_BYTES:
            raise ValueError("Combined attachments exceed 10 MiB")
        return files

    @field_validator("assignment_id", mode="before")
    @classmethod
    def validate_assignment_id(cls, v: Any) -> uuid.UUID:
        return _coerce_uuid(v)


class GradePayload(BaseModel):
    """
    Educator-facing payload schema for offline grade writes.
    """
    grade: float = Field(..., ge=0.0, le=100.0, description="Grade percentage value (0.0 to 100.0)")
    version: Optional[int] = Field(default=None, ge=1)
    feedback: Optional[str] = Field(default=None, max_length=2000)
    grade_status: GradeStatus = Field(default="graded", description="Educator's verdict on the scored work")

    @field_validator("grade_status", mode="before")
    @classmethod
    def default_status(cls, v: Any) -> Any:
        # Older clients can send 'pending' or null alongside a score.
        return "graded" if v in (None, "pending") else v

# Backward-compatibility alias
SubmissionPayloadSchema = SubmissionContentPayload


class SyncTransactionIn(BaseModel):
    transaction_id: uuid.UUID
    entity_type: str = Field(..., description="Entity type being mutated (e.g., 'submission')")
    entity_id: uuid.UUID
    action: str = Field(..., description="Mutation action: CREATE, UPDATE, DELETE")
    payload: Dict[str, Any]
    client_timestamp: datetime
    schema_version: int = Field(
        default=1,
        description="Schema version of the transaction payload for backward compatibility"
    )
    # Campus relay only: digest of the exact answer (text and attachment hashes) the grader reviewed.
    reviewed_answer: Optional[str] = Field(default=None, pattern="^[a-f0-9]{64}$")

    @field_validator("transaction_id", "entity_id", mode="before")
    @classmethod
    def validate_uuids(cls, v: Any) -> uuid.UUID:
        return _coerce_uuid(v)

class SyncBatchRequest(BaseModel):
    actor_id: Optional[uuid.UUID] = None
    client_last_acked_id: Optional[int] = Field(
        default=None,
        description="Last acknowledged local IndexedDB log ID for resume-from-last-ack (FR-16)"
    )
    transactions: List[SyncTransactionIn] = Field(max_length=50)

class SyncTransactionResult(BaseModel):
    reviewed_answer: Optional[str] = Field(default=None, pattern="^[a-f0-9]{64}$")
    transaction_id: uuid.UUID
    status: str = Field(..., description="'accepted', 'rejected', 'skipped', or 'unsupported_schema_version'")
    server_sequence: Optional[int] = Field(default=None, description="Authoritative server-assigned sequence number")
    synced_at: Optional[datetime] = None
    error: Optional[str] = None
    code: Optional[str] = None
    retryable: bool = False
    server_content: Optional[str] = None
    submission_version: Optional[int] = None
    attachment_refs: list[str] = Field(default_factory=list)



class SyncBatchResponse(BaseModel):
    results: List[SyncTransactionResult]
    synced_count: int
    error_count: int
