from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Literal, Optional
from pydantic import AfterValidator, BaseModel, EmailStr, ConfigDict, ValidationError, model_validator
from app.core.exceptions import DomainException
from app.models import UserRole


def _check_password(password: str) -> str:
    # Avoid returning the raw input in a Pydantic validation response.
    if len(password) < 6 or not password.strip() or len(password.encode("utf-8")) > 72:
        raise DomainException("Use at least 6 characters and at most 72 UTF-8 bytes", status_code=422)
    return password


NewPassword = Annotated[str, AfterValidator(_check_password)]


def check_login_password(password: str) -> str:
    """Reject characters removed by the login form before key derivation."""
    if password != password.strip() or re.search(r"[\u200B-\u200F\uFEFF\u202A-\u202E]", password):
        raise DomainException("Remove surrounding spaces and invisible directional marks", status_code=422)
    return password


class FirstPassword(BaseModel):
    email: EmailStr
    temporary_password: str
    new_password: Annotated[NewPassword, AfterValidator(check_login_password)]

    @model_validator(mode="wrap")
    @classmethod
    def redact_invalid_payload(cls, data, handler):
        # A missing field would otherwise echo the entire request, including both secrets.
        try:
            return handler(data)
        except ValidationError:
            raise DomainException("Invalid first password request", status_code=422) from None


class UserRegister(BaseModel):
    """
    Schema representing user registration payload parameters.
    """
    full_name: str
    email: EmailStr
    password: NewPassword
    role: Literal[UserRole.student] = UserRole.student
    preferred_language: str = "en"
    requires_guardian_consent: bool = False
    guardian_email: Optional[EmailStr] = None


class UserLogin(BaseModel):
    """
    Schema representing user login credentials.
    """
    email: EmailStr
    password: str

class TokenResponse(BaseModel):
    """
    Schema representing successful JWT authentication response package containing access and refresh tokens.
    """
    access_token: str
    refresh_token: Optional[str] = None
    token_type: str = "bearer"

class TokenRefreshRequest(BaseModel):
    """
    Schema representing explicit token refresh request body payload (optional fallback if HttpOnly cookie not present).
    """
    refresh_token: Optional[str] = None


class RoleSwitchRequest(BaseModel):
    """
    Schema representing a request to switch the active role of an authenticated user.
    """
    role: UserRole


class UserRead(BaseModel):
    """
    Schema representing read-only user profile structure returned in API responses.
    """
    id: uuid.UUID
    full_name: str
    email: str
    role: UserRole
    status: str = "active"
    must_change_password: bool = False
    preferred_language: str
    requires_guardian_consent: bool = False
    guardian_email: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class LoginResponse(TokenResponse):
    user: UserRead


class UserAuthClaims(BaseModel):
    """
    Lightweight schema representing decoded JWT claims for dependency injection.
    """
    user_id: uuid.UUID
    role: UserRole
    email: Optional[str] = None

    @property
    def id(self) -> uuid.UUID:
        """Alias for user_id to maintain interface parity with User model."""
        return self.user_id




