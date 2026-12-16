"""
Asala Hub API Gateway Entrypoint.

Initializes FastAPI application instance, mounts HTTP middleware, configures CORS,
registers global domain exception handlers, and mounts API routers.
"""

from __future__ import annotations

import os
import json
import logging
import asyncio
from datetime import datetime, timezone
from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends, Response, status
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.gzip import GZipMiddleware
from sqlmodel import Session, select

from app.core.config import settings
from app.models.backup import BackupStatus
from sqlalchemy.exc import SQLAlchemyError
from app.core.exceptions import DomainException, domain_exception_handler
from app.core.middleware import (
    security_and_logging_middleware,
    gzip_request_decompression_middleware,
    setup_cors,
)
from app.core.database import get_session
from app.routers import auth, courses, modules, assignments, sync, admin, cohorts
from app.services.campus_sync_service import run_campus_sync_loop

# Configure system logger
logger = logging.getLogger("asala_hub")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Ensure required local directories exist
    os.makedirs(settings.MEDIA_UPLOAD_DIR, exist_ok=True)
    os.makedirs("backups", exist_ok=True)

    sync_task = None
    if settings.CAMPUS_MODE:
        logger.info("Initializing Campus Sync background service...")
        sync_task = asyncio.create_task(run_campus_sync_loop())
    yield
    if sync_task:
        sync_task.cancel()


app = FastAPI(
    title="Asala Hub API",
    description="Offline-first e-learning PWA Backend Services",
    version="0.1.0",
    lifespan=lifespan,
)

# Register custom domain exception handlers
app.add_exception_handler(DomainException, domain_exception_handler)

# Add GZip compression middleware for HTTP responses > 500 bytes
app.add_middleware(GZipMiddleware, minimum_size=500)

# Mount HTTP request decompression, security headers, and request latency middleware
app.middleware("http")(gzip_request_decompression_middleware)
app.middleware("http")(security_and_logging_middleware)

# Configure CORS origins
setup_cors(app)


def _check_backup_health(session: Session) -> dict:
    if settings.BACKUP_STATUS_SOURCE == "file":
        return _file_backup_health()
    try:
        receipt = session.get(BackupStatus, 1)
    except SQLAlchemyError:
        logger.warning("HEALTH ALERT: External backup status unavailable")
        return {"status": "error", "source": "database", "stale": True}
    if receipt is None:
        return {"status": "unverified", "source": "database", "stale": True,
                "detail": "No external backup receipt recorded"}
    return {"source": "database", **_backup_status({
        "status": "success" if receipt.success else "failed",
        "timestamp": receipt.completed_at.replace(tzinfo=timezone.utc).isoformat(),
        "size_bytes": receipt.size_bytes,
    })}


def _file_backup_health() -> dict:
    """
    Check the status and age of the last database backup metadata file.
    Alerts via log warning if the backup is older than 24 hours or missing.
    """
    status_file = settings.BACKUP_STATUS_FILE
    if not os.path.exists(status_file):
        alt_file = os.path.join("/backups", "last_backup_status.json")
        if os.path.exists(alt_file):
            status_file = alt_file

    if not os.path.exists(status_file):
        logger.warning("HEALTH ALERT: Backup status metadata file is missing or not yet generated.")
        return {"status": "missing", "stale": True, "detail": "Backup status file not found"}

    try:
        with open(status_file, "r") as f:
            data = json.load(f)

        return _backup_status(data)
    except (OSError, ValueError, TypeError):
        logger.warning("Cannot read backup metadata")
        return {"status": "invalid", "stale": True}


def _backup_status(data: dict) -> dict:
    if not isinstance(data, dict):
        return {"status": "invalid", "stale": True}
    if data.get("status") == "failed":
        return {"status": "failed", "stale": True}
    size = data.get("size_bytes")
    timestamp_str = data.get("timestamp")
    if data.get("status") != "success" or type(size) is not int or size <= 0 or not isinstance(timestamp_str, str):
        return {"status": "invalid", "stale": True}
    try:
        backup_dt = datetime.fromisoformat(timestamp_str.replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - backup_dt).total_seconds()
    except (ValueError, TypeError, OverflowError):
        return {"status": "invalid", "stale": True}
    if age < 0:
        return {"status": "invalid", "stale": True}
    age_hours = round(age / 3600, 2)
    stale = age > 86400
    if stale:
        logger.warning(
            f"HEALTH ALERT: Database backup is stale! Last successful backup was {age_hours} hours ago (threshold: 24h)."
        )
    else:
        logger.info(f"Database backup is fresh: last backup was {age_hours} hours ago.")

    return {
        "status": "stale" if stale else "ok",
        "timestamp": timestamp_str,
        "age_hours": age_hours,
        "stale": stale,
        "size_bytes": data.get("size_bytes"),
    }



# System Health Check Endpoints
@app.get("/health", tags=["system"])
def health_check():
    """Liveness check verifying server availability."""
    return {"status": "ok"}


@app.get("/healthz", tags=["system"])
def healthz_check(response: Response, session: Session = Depends(get_session)):
    """
    Readiness check verifying database connection pool health and database backup freshness (<24h).
    """
    try:
        session.exec(select(1))
    except Exception as e:
        logger.error(f"Health check DB failure: {e}")
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "error", "database": "disconnected", "detail": str(e)}

    backup_info = _check_backup_health(session)
    return {
        "status": "ok",
        "database": "connected",
        "last_backup": backup_info,
    }



# Include feature routers
app.include_router(auth.router)
app.include_router(courses.router)
app.include_router(modules.router)
app.include_router(assignments.router)
app.include_router(sync.router)
app.include_router(admin.router)
app.include_router(cohorts.router)

# Mount media uploads directory for serving static media assets
uploads_dir = settings.MEDIA_UPLOAD_DIR
os.makedirs(uploads_dir, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=uploads_dir), name="uploads")


