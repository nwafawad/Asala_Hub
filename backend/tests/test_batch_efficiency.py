import asyncio
from uuid import uuid4

import httpx
import pytest
import sqlalchemy as sa

from app.core.config import settings
from app.models import Course, Module, TransactionLog, get_naive_utc_now
from app.schemas.sync import SyncBatchRequest
from app.services import campus_sync_service as relay
from app.services.sync_service import process_sync_batch
from test_sync_integrity import tx


def test_activity_page_checks_parents_once_and_replays(session, test_educator, test_student):
    course = Course(educator_id=test_educator.id, title="One", description="")
    actor = test_student.id
    ids = [uuid4() for _ in range(50)]
    session.add(course)
    session.flush()
    session.add_all([Module(id=mid, course_id=course.id, title="Lesson", content="",
                            order_index=i, content_type="reading") for i, mid in enumerate(ids)])
    session.commit()
    batch = SyncBatchRequest(transactions=[
        tx("module_progress", mid, "COMPLETE_MODULE", isCompleted=True) for mid in ids
    ])
    reads = []

    @sa.event.listens_for(session.get_bind(), "before_cursor_execute")
    def collect(conn, cursor, statement, params, context, many):
        if statement.lstrip().startswith("SELECT"):
            reads.append(statement)

    first = process_sync_batch(session, actor, batch)
    assert first.synced_count == 50 and len(reads) <= 10
    course.is_deleted = True
    session.commit()
    assert process_sync_batch(session, actor, batch) == first
    mixed = SyncBatchRequest(transactions=[
        tx("module", ids[0], "COMPLETE_MODULE", isCompleted=True),
        tx("quiz_attempt", uuid4(), "SUBMIT_ASSIGNMENT", scorePercentage=80),
        batch.transactions[1],
    ])
    result = process_sync_batch(session, actor, mixed)
    assert result.synced_count == 1
    assert [r.code for r in result.results if r.retryable] == ["missing_parent"] * 2


@pytest.mark.parametrize("use_async", [False, True])
def test_relay_releases_db_and_excludes_other_workers(session, test_student, monkeypatch, tmp_path, use_async):
    lock_path = tmp_path / "relay.lock"
    monkeypatch.setattr(settings, "CAMPUS_SYNC_LOCK_FILE", str(lock_path))
    monkeypatch.setattr(settings, "CAMPUS_SERVICE_ACCOUNT_TOKEN", str(uuid4()))
    tid = uuid4()
    session.add(TransactionLog(id=tid, user_id=test_student.id, entity_type="module_progress",
                               entity_id=uuid4(), payload={"isCompleted": True},
                               client_timestamp=get_naive_utc_now(), synced_at=None))
    session.commit()
    calls = []

    def send(request):
        assert not session.in_transaction()
        with relay.campus_relay_lock() as owned:
            assert not owned
        if relay.fcntl:
            with open(lock_path, "rb") as handle, pytest.raises(BlockingIOError):
                relay.fcntl.flock(handle, relay.fcntl.LOCK_EX | relay.fcntl.LOCK_NB)
        calls.append(1)
        return httpx.Response(200, json={"synced_count": 1, "error_count": 0, "results": [
            {"transaction_id": str(tid), "status": "accepted", "server_sequence": 42}
        ]})

    transport = httpx.MockTransport(send)

    async def push():
        async with httpx.AsyncClient(transport=transport) as client:
            return await relay.push_campus_batch_to_cloud_async(session, client)

    if use_async:
        assert asyncio.run(push()) == 1
    else:
        with httpx.Client(transport=transport) as client:
            assert relay.push_campus_batch_to_cloud(session, client) == 1
    assert calls == [1]
    assert session.get(TransactionLog, tid).synced_at is not None
    with relay.campus_relay_lock() as owned:
        assert owned
