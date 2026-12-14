"""
Campus Sync Service.

Manages scheduled background synchronization of on-campus PostgreSQL transaction logs
to the central cloud deployment endpoint, featuring exponential backoff retries,
explicit service authentication, and bulk database reconciliation.
"""

from __future__ import annotations

import uuid
import time
import logging
import asyncio
from typing import List, Optional, Union
from datetime import datetime, timezone
import httpx
from sqlmodel import Session, select, update, col

from app.core.config import settings
from app.core.database import get_session
from app.models import TransactionLog
from app.models.base import get_naive_utc_now
from app.schemas.sync import (
    SyncBatchRequest,
    SyncBatchResponse,
    SyncTransactionIn,
)

logger = logging.getLogger("asala_hub.campus_sync")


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
    for log in logs:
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
        )
        transactions.append(tx_in)

    return SyncBatchRequest(actor_id=logs[0].user_id if logs else None, transactions=transactions)


def get_effective_service_token() -> str:
    """
    Use only an explicitly provisioned relay credential.
    """
    return settings.CAMPUS_SERVICE_ACCOUNT_TOKEN.strip()


def confirmed_ids(batch: SyncBatchRequest, response: SyncBatchResponse) -> List[uuid.UUID]:
    accepted = []
    for tx in batch.transactions:
        matches = [r for r in response.results if r.transaction_id == tx.transaction_id]
        if len(matches) != 1 or matches[0].status != "accepted" or (matches[0].server_sequence or 0) <= 0:
            continue
        if tx.entity_type == "submission" and tx.payload.get("attachments"):
            if matches[0].attachment_refs != [a.get("sha256") for a in tx.payload["attachments"]]:
                continue
        accepted.append(tx.transaction_id)
    return accepted


def mark_logs_as_synced(session: Session, log_ids: List[uuid.UUID], logs_objs: Optional[List[TransactionLog]] = None) -> None:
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
        .values(synced_at=now)
    )
    if logs_objs:
        for log in logs_objs:
            if log.id in log_ids:
                log.synced_at = now
                session.add(log)
    session.commit()


def push_campus_batch_to_cloud(
    session: Session, client: Optional[httpx.Client] = None
) -> int:
    """
    Synchronous batch push with exponential backoff retry logic.
    """
    logs = get_unsynced_transaction_logs(session)
    if not logs:
        return 0

    batch_request = build_sync_batch_request(logs)
    token = get_effective_service_token()
    if not token:
        return 0
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }

    max_retries = settings.CAMPUS_SYNC_MAX_RETRIES
    close_client = False

    if client is None:
        client = httpx.Client(timeout=10.0)
        close_client = True

    try:
        for attempt in range(1, max_retries + 1):
            try:
                response = client.post(
                    settings.CLOUD_SYNC_ENDPOINT,
                    json=batch_request.model_dump(mode="json"),
                    headers=headers,
                )

                if response.status_code == 200:
                    batch_response = SyncBatchResponse.model_validate(response.json())
                    accepted_ids = confirmed_ids(batch_request, batch_response)

                    if accepted_ids:
                        mark_logs_as_synced(session, accepted_ids, logs_objs=logs)

                    logger.info(
                        f"Campus sync batch push success: {batch_response.synced_count} accepted, {batch_response.error_count} errors"
                    )
                    return len(accepted_ids)

                logger.warning(
                    f"Campus sync HTTP {response.status_code} on attempt {attempt}/{max_retries}"
                )

            except Exception as e:
                logger.warning(
                    f"Campus sync connection error on attempt {attempt}/{max_retries}: {type(e).__name__}"
                )

            if attempt < max_retries:
                sleep_duration = 0.5 * (2 ** (attempt - 1))
                time.sleep(sleep_duration)

    finally:
        if close_client:
            client.close()

    return 0


async def push_campus_batch_to_cloud_async(
    session: Session, client: Optional[httpx.AsyncClient] = None
) -> int:
    """
    Non-blocking async batch push with non-blocking asyncio backoff sleep.
    """
    logs = get_unsynced_transaction_logs(session)
    if not logs:
        return 0

    batch_request = build_sync_batch_request(logs)
    token = get_effective_service_token()
    if not token:
        return 0
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }

    max_retries = settings.CAMPUS_SYNC_MAX_RETRIES
    close_client = False

    if client is None:
        client = httpx.AsyncClient(timeout=10.0)
        close_client = True

    try:
        for attempt in range(1, max_retries + 1):
            try:
                response = await client.post(
                    settings.CLOUD_SYNC_ENDPOINT,
                    json=batch_request.model_dump(mode="json"),
                    headers=headers,
                )

                if response.status_code == 200:
                    batch_response = SyncBatchResponse.model_validate(response.json())
                    accepted_ids = confirmed_ids(batch_request, batch_response)

                    if accepted_ids:
                        mark_logs_as_synced(session, accepted_ids, logs_objs=logs)

                    logger.info(
                        f"Campus sync batch push success: {batch_response.synced_count} accepted, {batch_response.error_count} errors"
                    )
                    return len(accepted_ids)

                logger.warning(
                    f"Campus sync HTTP {response.status_code} on attempt {attempt}/{max_retries}"
                )

            except Exception as e:
                logger.warning(
                    f"Campus sync connection error on attempt {attempt}/{max_retries}: {type(e).__name__}"
                )

            if attempt < max_retries:
                sleep_duration = 0.5 * (2 ** (attempt - 1))
                await asyncio.sleep(sleep_duration)

    finally:
        if close_client:
            await client.aclose()

    return 0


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
                    session_gen = get_session()
                    session = next(session_gen)
                    try:
                        await push_campus_batch_to_cloud_async(session, client=async_client)
                    finally:
                        session.close()
                except Exception as exc:
                    logger.error(f"Unexpected error in campus sync loop: {type(exc).__name__}")

            try:
                await asyncio.sleep(settings.CAMPUS_SYNC_INTERVAL_SECONDS)
            except asyncio.CancelledError:
                break
    finally:
        await async_client.aclose()
        logger.info("Campus sync loop stopped.")
