"""
Authentication API Routers.

Exposes endpoints for user registration, user login authentication,
and retrieving the currently logged-in user profile details.
"""

from typing import Optional
from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlmodel import Session

from app.core.database import get_session
from app.core.exceptions import AuthenticationError, DomainException, PermissionDeniedError
from app.models import FirstLogin, User
from app.schemas.auth import FirstPassword, LoginResponse, UserRegister, TokenResponse, TokenRefreshRequest, UserRead, RoleSwitchRequest
from app.core.dependencies import get_current_user
from app.services import auth_service

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register(
    user_in: UserRegister,
    response: Response,
    session: Session = Depends(get_session)
) -> TokenResponse:
    """
    Register a new user, hash their password, and issue a JWT access token via HttpOnly cookie and body.
    """
    return auth_service.register_new_user(session, user_in, response)


@router.post("/login", response_model=LoginResponse)
def login(
    response: Response,
    form_data: OAuth2PasswordRequestForm = Depends(),
    session: Session = Depends(get_session)
) -> LoginResponse:
    """
    Authenticate credentials and generate a JWT access token via HttpOnly cookie and body.
    """
    return auth_service.authenticate_user(
        session=session,
        email=form_data.username,
        password=form_data.password,
        response=response,
    )


def require_first_login(
    body: FirstPassword, session: Session = Depends(get_session)
) -> tuple[User, FirstLogin, str]:
    """Require both the temporary password and a pending first login, never a bearer token."""
    user, pending = auth_service.verify_account(session, body.email, body.temporary_password)
    if not pending:
        raise AuthenticationError("Invalid or already used temporary password")
    if body.new_password == body.temporary_password:
        raise DomainException("Choose a different password", status_code=422)
    return user, pending, body.new_password


@router.post("/first-password", status_code=status.HTTP_204_NO_CONTENT, response_class=Response)
def first_password(
    verified: tuple[User, FirstLogin, str] = Depends(require_first_login),
    session: Session = Depends(get_session),
) -> None:
    """Set the first personal password. A separate sign-in establishes the session."""
    auth_service.complete_first_login(session, *verified)


@router.post("/refresh", response_model=TokenResponse)
def refresh_token(
    request: Request,
    response: Response,
    body: Optional[TokenRefreshRequest] = None,
    session: Session = Depends(get_session)
) -> TokenResponse:
    """
    Rotate and reissue access token (15 min) and refresh token (7 days) using a valid, non-revoked refresh token.
    Extracts refresh token from HttpOnly cookie or request body payload.
    """
    cookie_refresh = request.cookies.get("refresh_token")
    body_refresh = body.refresh_token if body and body.refresh_token else None
    raw_refresh = body_refresh or cookie_refresh

    return auth_service.refresh_tokens(
        session=session,
        raw_refresh_token=raw_refresh,
        response=response
    )


@router.post("/logout", status_code=status.HTTP_200_OK)
def logout(
    request: Request,
    response: Response,
    body: Optional[TokenRefreshRequest] = None,
    session: Session = Depends(get_session)
) -> dict:
    """
    Revoke current refresh token session and clear HttpOnly authentication cookies.
    """
    cookie_refresh = request.cookies.get("refresh_token")
    body_refresh = body.refresh_token if body and body.refresh_token else None
    raw_refresh = body_refresh or cookie_refresh


    auth_service.logout_user(
        session=session,
        raw_refresh_token=raw_refresh,
        response=response
    )
    return {"status": "logged_out", "message": "Logged out successfully and cookies cleared."}


@router.get("/me", response_model=UserRead)
def read_current_user(current_user: User = Depends(get_current_user)) -> User:
    """
    Return the profile info of the currently logged-in user.
    """
    return current_user


@router.post("/switch-role", deprecated=True)
def switch_role(
    body: RoleSwitchRequest,
    current_user: User = Depends(get_current_user),
) -> None:
    """Legacy endpoint. Accounts have a single role assigned during provisioning."""
    raise PermissionDeniedError("Account roles cannot be changed through self-service.")
