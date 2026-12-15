"""In-process /sync load and post-commit loss against isolated PostgreSQL."""

import asyncio
import os
from time import perf_counter
from uuid import UUID, uuid4

import httpx
import pytest
from sqlmodel import Session, select

from app.core import database
from app.core.security import create_access_token
from app.main import app
from app.models import AccountStatus, Submission, TransactionLog, User, UserRole
from test_sync_integrity import answer, tx
from test_sync_postgres import apply, pg  # noqa: F401 (shared migrated schema)


def test_sync_checks_actor_and_releases_read_transactions(client, session, test_student, student_token_headers):
    actor = test_student.id
    session.rollback()
    empty = {"transactions": []}
    other = str(uuid4())
    missing = {"Authorization": "Bearer " + create_access_token(subject=other, role=UserRole.student)}
    for headers, body, expected in [
        ({}, empty, 401),
        (missing, empty, 401),
        ({**student_token_headers, "X-Asala-Actor": other}, empty, 403),
        (student_token_headers, {**empty, "actor_id": other}, 403),
        (student_token_headers, {**empty, "actor_id": str(actor)}, 200),
    ]:
        response = client.post("/sync", json=body, headers=headers)
        assert response.status_code == expected
        assert not session.in_transaction()

    test_student.status = AccountStatus.suspended
    session.commit()
    assert client.post("/sync", json=empty, headers=student_token_headers).status_code == 403
    assert not session.in_transaction()


class LostReceipts(httpx.ASGITransport):
    """The server completes each request. Only the client misses the reply."""

    def __init__(self, drop):
        super().__init__(app=app)
        self.drop = set(drop)
        self.lost = {}
        self.active = self.peak = 0

    async def handle_async_request(self, request):
        self.active += 1
        self.peak = max(self.peak, self.active)
        try:
            response = await super().handle_async_request(request)
            actor = request.headers["X-Asala-Actor"]
            if actor in self.drop:
                self.drop.remove(actor)
                await response.aread()
                assert response.status_code == 200
                self.lost[actor] = response.json()
                raise httpx.ReadError("Simulated loss after commit", request=request)
            return response
        finally:
            self.active -= 1


async def reconnect(events):
    # Three clients in each twenty miss the first reply, deterministically.
    dropped = {str(uid) for i, uid in enumerate(events) if i % 20 < 3}
    transport = LostReceipts(dropped)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        async def send(uid):
            token = create_access_token(subject=uid, role=UserRole.student)
            try:
                response = await client.post("/sync", json={"actor_id": str(uid), "transactions": [events[uid]]},
                                             headers={"Authorization": f"Bearer {token}", "X-Asala-Actor": str(uid)})
            except httpx.ReadError:
                assert str(uid) in transport.lost
                return None
            assert response.status_code == 200
            return response.json()

        async def wave(users):
            # Let all request scopes finish before tearing down the test schema,
            # including when a regression causes a worker or pool timeout.
            results = await asyncio.gather(*(send(uid) for uid in users), return_exceptions=True)
            for result in results:
                if isinstance(result, BaseException):
                    raise result
            return results

        started = perf_counter()
        first = await wave(events)
        elapsed = perf_counter() - started
        replies = dict(zip(events, first))
        missing = [uid for uid, reply in replies.items() if reply is None]
        assert transport.peak == len(events)
        assert set(map(str, missing)) == set(transport.lost) == dropped
        retried = await wave(missing)
        for uid, reply in zip(missing, retried):
            assert reply == transport.lost[str(uid)]
            replies[uid] = reply
        print(f"{transport.peak} concurrent requests in {elapsed:.2f}s, "
              f"{len(missing)} lost replies recovered in {perf_counter() - started - elapsed:.2f}s")
        return replies


@pytest.mark.skipif(
    not os.getenv("ASALA_TEST_POSTGRES_URL"),
    reason="Set ASALA_TEST_POSTGRES_URL to a disposable PostgreSQL database",
)
def test_concurrent_reconnect_after_commit(pg, monkeypatch):
    count = 500 if os.getenv("ASALA_SYNC_LOAD") == "1" else 80
    educator, course, assignment = uuid4(), uuid4(), uuid4()
    events = {
        uuid4(): {**answer(assignment, uuid4(), f"Answer {i}", version=0), "schema_version": 3}
        for i in range(count)
    }
    with Session(pg) as session:
        for uid in [educator, *events]:
            session.add(User(id=uid, email=f"{uid}@example.org", full_name="Load test", password_hash="disabled",
                             role=UserRole.educator if uid == educator else UserRole.student))
        session.commit()
    assert apply(pg, educator, tx("course", course, "UPDATE_COURSE", title="Course"),
                 tx("assignment", assignment, "CREATE_ASSIGNMENT", title="Work", courseId=str(course))).synced_count == 2
    # Keep FastAPI's request-scoped sessions, JWT verification and role checks intact.
    monkeypatch.setattr(database, "engine", pg)
    replies = asyncio.run(reconnect(events))
    assert pg.pool.checkedout() == 0
    with Session(pg) as session:
        rows = session.exec(select(Submission)).all()
        logs = session.exec(select(TransactionLog).where(TransactionLog.entity_type == "submission")).all()
        assert len(rows) == len(logs) == len({log.server_sequence for log in logs}) == count
        assert {row.student_id for row in rows} == {log.user_id for log in logs} == set(events)
        for row in rows:
            event = events[row.student_id]
            assert row.id == UUID(event["entity_id"]) and row.version == 1
            assert row.content == event["payload"]["content"] and row.sync_status.value == "synced"
        for log in logs:
            reply = replies[log.user_id]
            assert reply["synced_count"] == 1 and reply["error_count"] == 0
            result, = reply["results"]
            assert result["transaction_id"] == str(log.id) == events[log.user_id]["transaction_id"]
            assert result["status"] == "accepted" and result["submission_version"] == 1
            assert result["server_sequence"] == log.server_sequence


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")
def test_authenticated_metadata_wave_releases_connections(pg, monkeypatch):
    users = [uuid4() for _ in range(80)]
    with Session(pg) as session:
        session.add_all([User(id=uid, role=UserRole.student, full_name="Polling",
                              email=f"{uid}@example.org", password_hash="disabled") for uid in users])
        session.commit()
    monkeypatch.setattr(database, "engine", pg)

    async def wave():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://local") as client:
            async def poll(uid):
                token = create_access_token(subject=uid, role=UserRole.student)
                return await client.get("/assignments/my-submissions/metadata", headers={
                    "Authorization": f"Bearer {token}", "X-Asala-Actor": str(uid),
                })
            return await asyncio.gather(*(poll(uid) for uid in users), return_exceptions=True)

    started = perf_counter()
    responses = asyncio.run(wave())
    assert perf_counter() - started < 10
    assert all(isinstance(r, httpx.Response) and r.status_code == 200 for r in responses)
    assert pg.pool.checkedout() == 0
