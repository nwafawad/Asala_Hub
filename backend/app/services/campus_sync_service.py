"""
Campus Sync Service.

Manages scheduled background synchronization of on-campus PostgreSQL transaction logs
to the central cloud deployment endpoint, featuring exponential backoff retries,
explicit service authentication, and bulk database reconciliation.

Every backend worker runs the loop, but a host-local file lock lets only one of
them relay at a time. No database connection is held during HTTP or backoff.
"""

from __future__ import annotations

import os
import uuid
import time
import logging
import asyncio
import tempfile
import threading
from datetime import timedelta
from contextlib import contextmanager
from typing import Iterator, List, Optional

import httpx
from sqlalchemy import and_, or_
from sqlalchemy.orm import aliased
from sqlmodel import Session, select, update, col

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX hosts fall back to the in-process lock.
    fcntl = None

from app.services.campus_decisions import DECISION
from app.core.config import settings
from app.core.database import engine
from app.models import TransactionLog
from app.models.base import get_naive_utc_now
from app.schemas.sync import (
    SyncBatchRequest,
    SyncBatchResponse,
    SyncTransactionIn,
)

logger = logging.getLogger("asala_hub.campus_sync")

_relay_in_process = threading.Lock()


def relay_lock_path() -> str:
    """Path of the lock file that every worker on this host must share."""
    return settings.CAMPUS_SYNC_LOCK_FILE.strip() or os.path.join(
        tempfile.gettempdir(), "asala_hub_campus_relay.lock"
    )


@contextmanager
def campus_relay_lock() -> Iterator[bool]:
    """
    Yield True for the single caller on this host that may relay now, else False.

    Uvicorn workers are separate processes, so a non-blocking exclusive flock()
    on a local file coordinates them. The kernel drops the lock when the file is
    closed or the process exits, so a crashed worker cannot leave it stale. The
    lock does not span hosts: run one campus backend host per campus database.
    """
    if not _relay_in_process.acquire(blocking=False):
        yield False
        return
    fd = None
    try:
        acquired = True
        if fcntl is not None:
            path = relay_lock_path()
            try:
                fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                acquired = False
            except OSError as exc:
                logger.warning(f"Campus relay lock unavailable at {path}: {type(exc).__name__}")
                acquired = False
        yield acquired
    finally:
        if fd is not None:
            os.close(fd)
        _relay_in_process.release()


def get_unsynced_transaction_logs(
    session: Session, limit: int = settings.CAMPUS_SYNC_BATCH_SIZE
) -> List[TransactionLog]:
    """
    Query unsynced transaction logs from local campus database.
    """
    return list(
        session.exec(
            select(TransactionLog)
            .where(col(TransactionLog.synced_at) == None)
            .order_by(col(TransactionLog.server_sequence).asc(), col(TransactionLog.created_at).asc())
            .limit(min(limit, 50))
        ).all()
    )


def build_sync_batch_request(logs: List[TransactionLog]) -> SyncBatchRequest:
    """
    Convert TransactionLog database rows into SyncBatchRequest DTO.
    """
    transactions: List[SyncTransactionIn] = []
    targets = set()
    for log in logs:
        if transactions and (log.entity_type == DECISION or logs[0].entity_type == DECISION
                             or log.entity_id in targets):
            break
        targets.add(log.entity_id)
        if log.user_id != logs[0].user_id:
            break  # Forward one consecutive actor group at a time.

        tx_in = SyncTransactionIn(
            transaction_id=log.id,
            entity_type=log.entity_type,
            entity_id=log.entity_id,
            action=log.action,
            payload=log.payload,
            client_timestamp=log.client_timestamp,
            schema_version=log.schema_version,
            reviewed_answer=log.reviewed_answer,
        )
        transactions.append(tx_in)

    return SyncBatchRequest(actor_id=logs[0].user_id if logs else None, transactions=transactions)


def get_effective_service_token() -> str:
    """
    Use only an explicitly provisioned relay credential.
    """
    return settings.CAMPUS_SERVICE_ACCOUNT_TOKEN.strip()


def classify_receipts(
    batch: SyncBatchRequest, response: SyncBatchResponse, versions: Optional[dict] = None
) -> tuple[List[uuid.UUID], List[uuid.UUID]]:
    """
    Split a response into (confirmed, diverged) transaction IDs.

    A receipt confirms a write only if it names the same revision and files the
    campus holds. `versions` maps transaction IDs to the campus revision. An
    accepted receipt for a different state is diverged: replay cannot fix it.
    Missing proof is neither, so the row stays pending and is retried.
    """
    versions = versions or {}
    confirmed, diverged = [], []
    for tx in batch.transactions:
        matches = [r for r in response.results if r.transaction_id == tx.transaction_id]
        if len(matches) != 1 or matches[0].status != "accepted" or (matches[0].server_sequence or 0) <= 0:
            continue
        got = matches[0].submission_version
        expected = tx.payload["answer"]["version"] if tx.entity_type == DECISION else (
            versions.get(tx.transaction_id) if tx.entity_type == "submission" else None)
        if tx.entity_type in (DECISION, "submission") and expected is not None:
            if got is None:
                continue
            if got != expected:
                diverged.append(tx.transaction_id)
                continue
        if tx.reviewed_answer is not None:
            if matches[0].reviewed_answer is None:
                continue
            if matches[0].reviewed_answer != tx.reviewed_answer:
                diverged.append(tx.transaction_id)
                continue
        if tx.entity_type == "submission" and tx.payload.get("attachments"):
            if matches[0].attachment_refs != [a.get("sha256") for a in tx.payload["attachments"]]:
                diverged.append(tx.transaction_id)
                continue
        confirmed.append(tx.transaction_id)
    return confirmed, diverged


def confirmed_ids(
    batch: SyncBatchRequest, response: SyncBatchResponse, versions: Optional[dict] = None
) -> List[uuid.UUID]:
    return classify_receipts(batch, response, versions)[0]


def mark_logs_as_synced(session: Session, log_ids: List[uuid.UUID], *, commit: bool = True) -> None:
    """
    Bulk update synced_at timestamp on transaction log records in a single SQL operation.
    """
    if not log_ids:
        return

    now = get_naive_utc_now()
    # Bulk update query
    session.exec(
        update(TransactionLog)
        .where(col(TransactionLog.id).in_(log_ids))
        .values(synced_at=now, relay_retry_at=None)
    )
    if commit:
        session.commit()


def list_blocked_logs(session: Session):
    """Rows quarantined by the relay, in the order they were written."""
    return session.exec(
        select(TransactionLog.id, TransactionLog.entity_type, TransactionLog.action, TransactionLog.entity_id,
               TransactionLog.user_id, TransactionLog.server_sequence, TransactionLog.applied_version,
               TransactionLog.relay_blocked_at)
        .where(col(TransactionLog.synced_at).is_(None), col(TransactionLog.relay_blocked_at).is_not(None))
        .order_by(col(TransactionLog.server_sequence))
    )


def release_blocked_logs(session: Session, log_ids: List[uuid.UUID]) -> int:
    """
    Make reviewed quarantined rows eligible again. Returns how many were released.

    Nothing is acknowledged or edited: the worker replays the same transaction,
    and the cloud still rejects it if the sites truly disagree. Rows that were
    blocked only because a later row failed first (before ordering was
    enforced) now go through behind their prerequisites.
    """
    if not log_ids:
        return 0
    result = session.exec(update(TransactionLog).where(
        col(TransactionLog.id).in_(log_ids), col(TransactionLog.synced_at).is_(None),
        col(TransactionLog.relay_blocked_at).is_not(None),
    ).values(relay_blocked_at=None, relay_retry_at=None))
    session.commit()
    return result.rowcount


def _read_next_batch(session: Session) -> Optional[SyncBatchRequest]:
    """
    Read the next actor group, then end the read-only transaction.

    Ending it returns the pooled connection before any network wait. Callers
    must commit their own pending work before relaying.
    """
    if session.new or session.dirty or session.deleted:
        raise ValueError("The relay requires a dedicated session without pending writes")
    try:
        now = get_naive_utc_now()
        row, prior = TransactionLog, aliased(TransactionLog)
        # Revisions are applied under a lock after sequences are reserved, so
        # one submission's rows are ordered by revision. Other rows use sequence.
        by_revision = and_(prior.applied_version.is_not(None), row.applied_version.is_not(None))
        same_entity_earlier = and_(prior.entity_id == row.entity_id, or_(
            and_(by_revision, or_(prior.applied_version < row.applied_version,
                                  and_(prior.applied_version == row.applied_version,
                                       prior.server_sequence < row.server_sequence))),
            and_(~by_revision, prior.server_sequence < row.server_sequence),
        ))
        # For the same submission, revision order must win even for one actor.
        same_user_earlier = and_(prior.user_id == row.user_id, prior.entity_id != row.entity_id,
                                 prior.server_sequence < row.server_sequence)
        # Keep the pending stream visible to operators. Only an earlier failed
        # write fences later work: a blocked actor cannot overtake it and a
        # grader cannot pass a blocked answer. A later failure never fences it.
        failed_before = select(prior.id).where(
            prior.synced_at.is_(None),
            or_(prior.relay_blocked_at.is_not(None), prior.relay_retry_at > now),
            or_(same_user_earlier, same_entity_earlier),
        ).exists()
        # Any earlier unsent write to the same answer must reach the cloud first,
        # whichever actor wrote it, so the cloud sees the same order of changes.
        answer_types = (DECISION, "submission")
        unsent_before = select(prior.id).where(
            prior.synced_at.is_(None), same_entity_earlier,
            col(prior.entity_type).in_(answer_types), col(row.entity_type).in_(answer_types),
        ).exists()
        logs = list(session.exec(
            select(row).where(
                col(row.synced_at).is_(None), col(row.relay_blocked_at).is_(None),
                or_(col(row.relay_retry_at).is_(None), row.relay_retry_at <= now),
                ~failed_before, ~unsent_before,
            )
            .order_by(col(row.server_sequence), col(row.created_at))
            .limit(min(settings.CAMPUS_SYNC_BATCH_SIZE, 50))
        ).all())
        return build_sync_batch_request(logs) if logs else None
    finally:
        session.rollback()


def _record_receipts(session: Session, batch: SyncBatchRequest, response: SyncBatchResponse) -> int:
    """Mark confirmed rows as forwarded in a new short transaction."""
    sent = [tx.transaction_id for tx in batch.transactions]
    versions = dict(session.exec(
        select(TransactionLog.id, TransactionLog.applied_version).where(col(TransactionLog.id).in_(sent))
    ).all())
    accepted_ids, diverged = classify_receipts(batch, response, versions)
    pending = set(sent) - set(accepted_ids)
    # Never acknowledge an answer that differs from the campus. Keep it visible.
    blocked = set(diverged) | {r.transaction_id for r in response.results if r.transaction_id in pending
               and r.status in ("rejected", "unsupported_schema_version") and not r.retryable}
    try:
        now = get_naive_utc_now()
        if blocked:
            session.exec(update(TransactionLog).where(
                col(TransactionLog.id).in_(blocked), col(TransactionLog.synced_at).is_(None),
            ).values(relay_blocked_at=now, relay_retry_at=None))
        if pending - blocked:
            # A missing receipt, retryable parent or unavailable actor should
            # leave room for unrelated work on the next scheduling cycle.
            delay = max(60, settings.CAMPUS_SYNC_INTERVAL_SECONDS * 3)
            session.exec(update(TransactionLog).where(
                col(TransactionLog.id).in_(pending - blocked), col(TransactionLog.synced_at).is_(None),
            ).values(relay_retry_at=now + timedelta(seconds=delay)))
        mark_logs_as_synced(session, accepted_ids, commit=False)
        session.commit()
        if blocked:
            logger.warning("Campus relay quarantined transaction IDs %s", [str(i) for i in blocked])
    except Exception:
        session.rollback()
        raise
    logger.info(
        f"Campus sync batch push success: {response.synced_count} accepted, {response.error_count} errors"
    )
    return len(accepted_ids)


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _backoff(attempt: int) -> float:
    return 0.5 * (2 ** (attempt - 1))


def push_campus_batch_to_cloud(
    session: Session, client: Optional[httpx.Client] = None
) -> int:
    """
    Synchronous batch push with exponential backoff retry logic.
    """
    token = get_effective_service_token()
    if not token:
        return 0
    with campus_relay_lock() as acquired:
        if not acquired:
            logger.debug("Campus relay is running in another worker; skipping this cycle.")
            return 0
        batch_request = _read_next_batch(session)
        if batch_request is None:
            return 0

        body = batch_request.model_dump(mode="json")
        max_retries = settings.CAMPUS_SYNC_MAX_RETRIES
        close_client = client is None
        if client is None:
            client = httpx.Client(timeout=10.0)

        batch_response = None
        try:
            for attempt in range(1, max_retries + 1):
                try:
                    response = client.post(
                        settings.CLOUD_SYNC_ENDPOINT,
                        json=body,
                        headers=_headers(token),
                    )
                    if response.status_code == 200:
                        batch_response = SyncBatchResponse.model_validate(response.json())
                        break
                    logger.warning(
                        f"Campus sync HTTP {response.status_code} on attempt {attempt}/{max_retries}"
                    )
                except Exception as e:
                    logger.warning(
                        f"Campus sync connection error on attempt {attempt}/{max_retries}: {type(e).__name__}"
                    )

                if attempt < max_retries:
                    time.sleep(_backoff(attempt))
        finally:
            if close_client:
                client.close()

        if batch_response is None:
            batch_response = SyncBatchResponse(results=[], synced_count=0, error_count=len(batch_request.transactions))
        return _record_receipts(session, batch_request, batch_response)


async def push_campus_batch_to_cloud_async(
    session: Session, client: Optional[httpx.AsyncClient] = None
) -> int:
    """
    Non-blocking async batch push with non-blocking asyncio backoff sleep.
    """
    token = get_effective_service_token()
    if not token:
        return 0
    with campus_relay_lock() as acquired:
        if not acquired:
            logger.debug("Campus relay is running in another worker; skipping this cycle.")
            return 0
        batch_request = _read_next_batch(session)
        if batch_request is None:
            return 0

        body = batch_request.model_dump(mode="json")
        max_retries = settings.CAMPUS_SYNC_MAX_RETRIES
        close_client = client is None
        if client is None:
            client = httpx.AsyncClient(timeout=10.0)

        batch_response = None
        try:
            for attempt in range(1, max_retries + 1):
                try:
                    response = await client.post(
                        settings.CLOUD_SYNC_ENDPOINT,
                        json=body,
                        headers=_headers(token),
                    )
                    if response.status_code == 200:
                        batch_response = SyncBatchResponse.model_validate(response.json())
                        break
                    logger.warning(
                        f"Campus sync HTTP {response.status_code} on attempt {attempt}/{max_retries}"
                    )
                except Exception as e:
                    logger.warning(
                        f"Campus sync connection error on attempt {attempt}/{max_retries}: {type(e).__name__}"
                    )

                if attempt < max_retries:
                    await asyncio.sleep(_backoff(attempt))
        finally:
            if close_client:
                await client.aclose()

        if batch_response is None:
            batch_response = SyncBatchResponse(results=[], synced_count=0, error_count=len(batch_request.transactions))
        return _record_receipts(session, batch_request, batch_response)


async def run_campus_sync_loop(stop_event: Optional[asyncio.Event] = None) -> None:
    """
    Periodic non-blocking background loop for campus node sync.
    Runs continuously if CAMPUS_MODE is enabled.
    """
    logger.info("Campus sync loop started.")
    async_client = httpx.AsyncClient(timeout=10.0)

    try:
        while True:
            if stop_event and stop_event.is_set():
                break

            if settings.CAMPUS_MODE:
                try:
                    with Session(engine) as session:
                        await push_campus_batch_to_cloud_async(session, client=async_client)
                except Exception as exc:
                    logger.error(f"Unexpected error in campus sync loop: {type(exc).__name__}")

            try:
                await asyncio.sleep(settings.CAMPUS_SYNC_INTERVAL_SECONDS)
            except asyncio.CancelledError:
                break
    finally:
        await async_client.aclose()
        logger.info("Campus sync loop stopped.")
