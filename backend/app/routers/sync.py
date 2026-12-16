"""
Sync Engine API Router.

Exposes endpoint for processing offline batch transactions from client IndexedDB queue (FR-20).
"""

from secrets import compare_digest
from app.core.config import settings
from fastapi import Header, APIRouter, Depends, status, BackgroundTasks
from sqlmodel import Session

from app.core.database import get_session
from app.core.exceptions import PermissionDeniedError
from app.core.dependencies import get_current_user, get_current_user_claims
from app.schemas.auth import UserAuthClaims
from app.models import FirstLogin, User
from app.schemas.sync import SyncBatchRequest, SyncBatchResponse
from app.services import campus_decisions, sync_service

router = APIRouter(prefix="/sync", tags=["Sync Engine"])


@router.post("", response_model=SyncBatchResponse, status_code=status.HTTP_200_OK)
def sync_batch(
    batch: SyncBatchRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_session),
    claims: UserAuthClaims = Depends(get_current_user_claims),
    x_asala_actor: str | None = Header(default=None),
) -> SyncBatchResponse:
    """
    Accepts a batch of offline transaction logs from client IndexedDB queue (FR-20).
    Processes entity mutations idempotently and updates sync records.

    **Schema Versioning**:
    - **Current Schema Version**: `4`
    - **Minimum Supported Schema Version**: `1`
    - **Default Version**: `1` (if omitted by legacy callers)

    Transactions sending a `schema_version` below `MIN_SUPPORTED_SCHEMA_VERSION` will be rejected
    per-transaction with `status: "unsupported_schema_version"`. Older supported schema versions
    are automatically normalized before processing.
    """
    # Authentication and writes must share one worker slot. Under a burst of
    # reconnects, checking out DB connections in a separate sync dependency
    # can leave every worker waiting for connections held by queued handlers.
    try:
        actor_id = get_current_user(claims=claims, x_asala_actor=x_asala_actor, session=db).id
        if batch.actor_id is not None and batch.actor_id != actor_id:
            raise PermissionDeniedError("Account changed")
        response = sync_service.process_sync_batch(db, actor_id, batch)
    finally:
        # Nonempty batches commit in the service. Release read transactions
        # and failed writes before yielding to response or background workers.
        if db.in_transaction():
            db.rollback()
    background_tasks.add_task(sync_service.post_sync_telemetry, actor_id, response.synced_count)
    return response


def require_campus(authorization: str = Header(default="")) -> None:
    """Only explicitly paired campus nodes may relay another actor's log."""
    secret = settings.CAMPUS_SERVICE_ACCOUNT_TOKEN.strip()
    if settings.CAMPUS_MODE or not secret or not compare_digest(
        authorization.encode(), f"Bearer {secret}".encode()
    ):
        raise PermissionDeniedError()


@router.post("/campus", response_model=SyncBatchResponse, dependencies=[Depends(require_campus)])
def receive_campus_batch(batch: SyncBatchRequest, db: Session = Depends(get_session)):
    actor = db.get(User, batch.actor_id) if batch.actor_id else None
    if not actor or actor.role == "admin" or db.get(FirstLogin, actor.id):
        raise PermissionDeniedError()
    if any(tx.entity_type == campus_decisions.DECISION for tx in batch.transactions):
        if len(batch.transactions) != 1:
            raise PermissionDeniedError()
        return campus_decisions.receive(db, actor, batch.transactions[0])
    return sync_service.process_sync_batch(db, actor.id, batch, from_campus=True)
