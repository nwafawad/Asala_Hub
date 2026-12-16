"""
Core FastAPI Dependencies.

Provides authentication claim parsing, role-based access control (RBAC),
and reusable resource verification dependencies.
"""

from __future__ import annotations

import uuid
from typing import List, Optional
from fastapi import Depends, Header, Request
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, ExpiredSignatureError
from sqlmodel import Session, select

from app.core.config import settings
from app.crud.enrollment import has_access
from app.models import FirstLogin
from app.core.database import get_session
from app.core.security import decode_access_token
from app.core.exceptions import (
    AuthenticationError,
    PermissionDeniedError,
    ResourceNotFoundError,
)
from app.models import AccountStatus, User, UserRole, Course, Module, Assignment
from app.schemas.auth import UserAuthClaims
import app.crud.courses as crud_courses
import app.crud.modules as crud_modules
import app.crud.assignments as crud_assignments

# Configures OAuth2 authentication flow pointing to login endpoint
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=False)


def get_token_from_request(
    request: Request,
    header_token: Optional[str] = Depends(oauth2_scheme)
) -> str:
    """
    Extract JWT token from HttpOnly cookie or Authorization header.
    """
    cookie_token = request.cookies.get("access_token")
    token = header_token or cookie_token
    if not token:
        raise AuthenticationError("Could not validate credentials")
    return token


def get_current_user_claims(
    token: str = Depends(get_token_from_request)
) -> UserAuthClaims:
    """
    FastAPI dependency to extract JWT claims without forcing a database query.
    
    Raises:
        AuthenticationError: If token signature or claims are invalid or token is expired.
    Returns:
        UserAuthClaims: Struct containing user_id and role claims.
    """
    try:
        payload = decode_access_token(token)
        user_id = payload.get("sub")
        role = payload.get("role")
        if user_id is None or role is None:
            raise AuthenticationError("Could not validate credentials")
        return UserAuthClaims(user_id=uuid.UUID(str(user_id)), role=UserRole(role))
    except ExpiredSignatureError:
        raise AuthenticationError("Token has expired")
    except (JWTError, ValueError):
        raise AuthenticationError("Could not validate credentials")



def get_current_user(
    claims: UserAuthClaims = Depends(get_current_user_claims),
    x_asala_actor: Optional[str] = Header(default=None),
    session: Session = Depends(get_session)
) -> User:
    """
    FastAPI dependency to extract and authenticate the current user using a JWT bearer token.
    
    Raises:
        AuthenticationError: If user is not found in the database.
    Returns:
        User: The authenticated User database model.
    """
    if x_asala_actor and x_asala_actor != str(claims.user_id):
        raise PermissionDeniedError("Account changed")
    record = session.exec(
        select(User, FirstLogin.user_id).outerjoin(FirstLogin, FirstLogin.user_id == User.id)
        .where(User.id == claims.user_id).execution_options(populate_existing=True)
    ).first()
    if record is None:
        raise AuthenticationError("Could not validate credentials")
    user, challenge = record
    if user.status != AccountStatus.active:
        raise PermissionDeniedError("Your account has been suspended. Contact your administrator.")
    if challenge is not None:
        raise PermissionDeniedError("PASSWORD_CHANGE_REQUIRED")
    return user


class RoleChecker:
    """
    Callable dependency to check if the authenticated user matches one of the allowed roles.
    """
    def __init__(self, allowed_roles: List[UserRole]):
        """
        Initialize the RoleChecker with a list of permitted roles.
        """
        self.allowed_roles = set(allowed_roles)

    def __call__(
        self,
        current_user: User = Depends(get_current_user)
    ) -> User:
        """
        Enforce the role restrictions against the currently logged-in user.
        
        Raises:
            PermissionDeniedError: 403 Forbidden if the user's role is not allowed.
        """
        if current_user.role not in self.allowed_roles:
            raise PermissionDeniedError("You do not have permission to perform this action")
        return current_user


def require_role(*roles: UserRole):
    """
    Factory helper to enforce endpoint RBAC (Role-Based Access Control) policies.
    
    Usage:
        `Depends(require_role(UserRole.educator))`
    """
    return RoleChecker(list(roles))


def require_admin(current_user: User = Depends(require_role(UserRole.admin))) -> User:
    """
    Dependency helper to enforce that the authenticated user has the Admin role.
    """
    return current_user




# Resource Verification Dependencies

def check_course_access(session: Session, current_user: User, course: Course) -> None:
    if course.is_deleted:
        raise ResourceNotFoundError("Course")
    if settings.COHORT_MODE != "enforce" or current_user.role == UserRole.admin:
        return
    if current_user.role == UserRole.educator and course.educator_id == current_user.id:
        return
    if current_user.role == UserRole.student and has_access(session, current_user.id, course.id):
        return
    raise PermissionDeniedError("Course access required")


def get_valid_course(
    course_id: uuid.UUID,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
) -> Course:
    """
    Fetch course by ID or raise ResourceNotFoundError.
    """
    course = crud_courses.get_course_by_id(session, course_id)
    if not course:
        raise ResourceNotFoundError("Course", course_id)
    check_course_access(session, current_user, course)
    return course


def get_valid_course_for_educator(
    course_id: uuid.UUID,
    current_user: User = Depends(require_role(UserRole.educator)),
    session: Session = Depends(get_session)
) -> Course:
    """
    Fetch course by ID and verify the currently authenticated educator is the owner.
    """
    course = get_valid_course(course_id, session, current_user)
    if course.educator_id != current_user.id:
        raise PermissionDeniedError("You do not have permission to modify this course")
    return course
