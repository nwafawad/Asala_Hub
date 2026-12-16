"""Serve existing module media URLs under the current course access policy."""

import mimetypes
from pathlib import Path
import re
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlmodel import Session, col, select

from app.core import dependencies
from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import ResourceNotFoundError
from app.models import Course, Module, User

router = APIRouter(prefix="/uploads", tags=["media"])


@router.get("/modules/{module_id}/{filename}", response_class=FileResponse)
@router.head("/modules/{module_id}/{filename}", response_class=FileResponse, include_in_schema=False)
def module_media(
    module_id: UUID,
    filename: str,
    current_user: User = Depends(dependencies.get_current_user),
    session: Session = Depends(get_session),
):
    """Use the persisted module's parent even when the request contains no course ID."""
    course = session.exec(
        select(Course).join(Module, Module.course_id == Course.id)
        .where(Module.id == module_id, col(Course.is_deleted).is_(False))
    ).first()
    if not course:
        raise ResourceNotFoundError("Media")
    dependencies.check_course_access(session, current_user, course)

    # Only the upload service's generated names are valid. Also reject symbolic
    # links in any component below the configured root, including to another class.
    if not re.fullmatch(r"audio\.mp3|original\.[a-zA-Z0-9]+", filename):
        raise ResourceNotFoundError("Media")
    path = Path(settings.MEDIA_UPLOAD_DIR).resolve() / "modules" / str(module_id) / filename
    try:
        if path.resolve(strict=True) != path or not path.is_file():
            raise ResourceNotFoundError("Media")
    except (OSError, RuntimeError):
        raise ResourceNotFoundError("Media") from None

    headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
    media_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    if not media_type.startswith(("audio/", "video/")):
        # Avoid executing active document formats on the API origin.
        media_type = "application/octet-stream"
        headers["Content-Disposition"] = "attachment"
    return FileResponse(path, media_type=media_type, headers=headers)


def register_media(app: FastAPI) -> None:
    """Select once at startup. Never mount a public fallback in enforced mode."""
    if settings.COHORT_MODE == "enforce":
        app.include_router(router)
    else:
        app.mount("/uploads", StaticFiles(directory=settings.MEDIA_UPLOAD_DIR), name="uploads")
