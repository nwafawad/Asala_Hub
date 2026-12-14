import os
from uuid import UUID, uuid4

import httpx
import pytest
import sqlalchemy as sa
from sqlmodel import Session

from app.core.config import settings
from app.crud import admin
from app.models import Submission, User, UserRole, TransactionLog
from app.routers.sync import receive_campus_batch
from app.schemas.admin import ConflictResolutionRequest
from app.schemas.sync import SyncBatchRequest
from app.services import campus_sync_service as relay
from test_submission_revisions import v3
from test_sync_integrity import tx
from test_sync_postgres import apply, migrate, pg  # noqa: F401

pytestmark = pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")


@pytest.fixture
def actors():
    return uuid4(), uuid4(), uuid4()


def seed(engine, actors):
    with Session(engine) as s:
        for who, role in zip(actors, (UserRole.educator, UserRole.student, UserRole.admin)):
            s.add(User(id=who, role=role, full_name="Test", email=f"{who}@example.org", password_hash="disabled"))
        s.commit()


@pytest.fixture
def course(pg, actors):
    seed(pg, actors)
    owner, _, _ = actors
    cid, aid = uuid4(), uuid4()
    result = apply(pg, owner,
                   tx("course", cid, "UPDATE_COURSE", title="Class"),
                   tx("assignment", aid, "CREATE_ASSIGNMENT", title="Essay", courseId=str(cid)))
    assert result.synced_count == 2
    return cid, aid


@pytest.fixture
def cloud(monkeypatch, actors):
    url = sa.engine.make_url(os.environ["ASALA_TEST_POSTGRES_URL"])
    base = sa.create_engine(url)
    name = "asala_review_" + uuid4().hex
    with base.begin() as conn:
        conn.execute(sa.schema.CreateSchema(name))
    scoped = url.update_query_dict({"options": "-csearch_path=" + name})
    second = sa.create_engine(scoped)
    try:
        with monkeypatch.context() as m:
            m.setattr(settings, "DATABASE_URL", scoped.render_as_string(hide_password=False))
            migrate("head")
        seed(second, actors)
        yield second
    finally:
        second.dispose()
        with base.begin() as conn:
            conn.execute(sa.schema.DropSchema(name, cascade=True))
        base.dispose()


@pytest.fixture
def campus(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "CAMPUS_MODE", True)
    monkeypatch.setattr(settings, "CAMPUS_SERVICE_ACCOUNT_TOKEN", uuid4().hex)
    monkeypatch.setattr(settings, "CAMPUS_SYNC_LOCK_FILE", str(tmp_path / "relay.lock"))
    monkeypatch.setattr(settings, "CLOUD_SYNC_ENDPOINT", "https://cloud.invalid/sync/campus")


def test_resolved_campus_answer_and_grade_reach_cloud(campus, pg, actors, course, cloud, monkeypatch):
    owner, student, reviewer = actors
    _, aid = course
    sid = uuid4()
    assert apply(pg, student, v3(aid, sid, "A")).synced_count == 1
    competing = v3(aid, sid, "B")
    assert apply(pg, student, competing).results[0].code == "version_conflict"
    with Session(pg) as s:
        current = admin.get_submission_for_resolution(s, sid)
        decision = ConflictResolutionRequest(strategy="accept_client",
            conflict_transaction_id=UUID(competing["transaction_id"]))
        result = admin.resolve_submission_conflict(s, current, decision, s.get(User, reviewer))
        assert (result.content, result.version) == ("B", 2)
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", grade=90, version=2)
    grade["schema_version"] = 3
    assert apply(pg, owner, grade).synced_count == 1
    later = tx("module_progress", aid, "COMPLETE_MODULE", isCompleted=True)
    assert apply(pg, student, later).synced_count == 1

    delivered = []

    def relay_request(request):
        # Local in-process transport. Scope under test starts after the paired service guard.
        batch = SyncBatchRequest.model_validate_json(request.content)
        with monkeypatch.context() as m, Session(cloud) as remote:
            m.setattr(settings, "CAMPUS_MODE", False)
            res = receive_campus_batch(batch, remote)
            if batch.transactions[0].entity_type == relay.DECISION:
                delivered.append(batch)
                assert receive_campus_batch(batch, remote) == res
                changed = batch.model_copy(deep=True)
                changed.transactions[0].payload["grade"] = 41
                assert receive_campus_batch(changed, remote).results[0].code == "identity"
                changed.transactions[0].transaction_id = uuid4()
                assert receive_campus_batch(changed, remote).results[0].code == "diverged"
        return httpx.Response(200, json=res.model_dump(mode="json"))

    with Session(pg) as local, httpx.Client(transport=httpx.MockTransport(relay_request)) as http:
        for _ in range(5):
            relay.push_campus_batch_to_cloud(local, client=http)
        assert len(delivered) == 1
        pending = [row.action for row in relay.get_unsynced_transaction_logs(local)]
    with Session(cloud) as remote:
        row = remote.get(Submission, sid)
        assert (row.content, row.grade, row.version, pending) == ("B", 90, 3, [])
        assert row.resolved_by == reviewer
    # The normal client handler cannot issue a decision.
    forged = delivered[0].transactions[0].model_dump(mode="json")
    forged["transaction_id"] = str(uuid4())
    assert apply(pg, student, forged).error_count == 1


def test_quarantine_fences_grades_but_forwards_other_actors(campus, pg, actors, course):
    educator, student, _ = actors
    _, aid = course
    sid, independent = uuid4(), uuid4()
    with Session(pg) as local:
        relay.mark_logs_as_synced(local, [log.id for log in relay.get_unsynced_transaction_logs(local)])
        local.add(User(id=independent, role=UserRole.student, full_name="Other",
                       email=f"{independent}@example.org", password_hash="disabled"))
        local.commit()
    first = v3(aid, sid, "First")
    assert apply(pg, student, first).synced_count == 1
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", grade=90, version=1)
    assert apply(pg, educator, grade).synced_count == 1
    activity = tx("module_progress", aid, "COMPLETE_MODULE", isCompleted=True)
    assert apply(pg, independent, activity).synced_count == 1
    sent = []

    def send(request):
        batch = SyncBatchRequest.model_validate_json(request.content)
        sent.append(batch.actor_id)
        return httpx.Response(200, json={
            "synced_count": int(batch.actor_id == independent),
            "error_count": int(batch.actor_id != independent),
            "results": [{"transaction_id": str(batch.transactions[0].transaction_id),
                         "server_sequence": 15,
                         "status": "accepted" if batch.actor_id == independent else "rejected"}],
        })

    with httpx.Client(transport=httpx.MockTransport(send)) as http:
        for expected in (0, 1, 0):
            with Session(pg) as local:
                assert relay.push_campus_batch_to_cloud(local, http) == expected
    assert sent == [student, independent]
    with Session(pg) as local:
        rejected, waiting = relay.get_unsynced_transaction_logs(local)
        assert rejected.relay_blocked_at and not waiting.relay_blocked_at
        assert waiting.user_id == educator
        rejected.relay_blocked_at = None
        local.commit()
        assert relay._read_next_batch(local).actor_id == student


def test_retryable_relay_backoff_survives_worker_switch(campus, pg, actors, course):
    from datetime import timedelta
    from app.models import get_naive_utc_now
    from app.schemas.sync import SyncBatchResponse

    with Session(pg) as local:
        batch = relay._read_next_batch(local)
        relay._record_receipts(local, batch, SyncBatchResponse(results=[], synced_count=0, error_count=2))
    with Session(pg) as local:
        assert relay._read_next_batch(local) is None
        for row in relay.get_unsynced_transaction_logs(local):
            assert row.relay_blocked_at is None and row.relay_retry_at is not None
            row.relay_retry_at = get_naive_utc_now() - timedelta(minutes=1)
        local.commit()
        assert relay._read_next_batch(local) == batch
