"""Durability tests for the actual client transaction shapes."""

import base64
import hashlib
from uuid import uuid4, UUID

import pytest
from sqlmodel import Session
from app.core.security import create_access_token
from app.models import Assignment, Course, Submission, SyncStatus, TransactionLog, User, UserRole
from app.schemas.sync import SyncBatchRequest
from app.services.sync_service import process_sync_batch


def tx(entity, identifier, action, **payload):
    return dict(transaction_id=str(uuid4()), entity_type=entity, entity_id=str(identifier),
                action=action, payload=payload, client_timestamp="2026-12-14T10:00:00+02:00", schema_version=2)


def post(client, auth, *items):
    response = client.post("/sync", json={"transactions": items}, headers=auth)
    assert response.status_code == 200
    return response.json()["results"]


def author(client, auth):
    course, assignment = uuid4(), uuid4()
    results = post(client, auth,
                   tx("course", course, "UPDATE_COURSE", title="Course"),
                   tx("assignment", assignment, "CREATE_ASSIGNMENT", courseId=str(course),
                      title="Assignment", type="assignment", content="Write an essay",
                      assignmentSchema={"instructions": "Write an essay"}))
    assert [r["status"] for r in results] == ["accepted", "accepted"]
    return course, assignment


def answer(aid, sid, text="Answer A", version=1, **extra):
    return tx("submission", sid, "CREATE_SUBMISSION", assignment_id=str(aid),
              content=text, version=version, **extra)


def additional_user(session, role):
    user = User(role=role, email=f"{uuid4()}@example.org", full_name="Second", password_hash="disabled")
    session.add(user)
    session.commit()
    return {"Authorization": "Bearer " + create_access_token(subject=user.id, role=user.role)}


def test_assignment_identity_files_and_ownership(client, session, student_token_headers, educator_token_headers):
    student, educator = student_token_headers, educator_token_headers
    course, aid = author(client, educator)
    assert session.get(Assignment, aid).course_id == course
    path = f"/courses/{course}/modules/full"
    assert client.get(path).status_code == 401
    module = client.get(path, headers=student).json()[0]
    assert module["id"] == str(aid)
    assert module["assignment_schema"]["instructions"] == "Write an essay"
    other = additional_user(session, UserRole.student)
    outsider = additional_user(session, UserRole.educator)
    sid = uuid4()
    data = b"student file\x00"
    file = dict(name="answer.txt", size=len(data), type="text/plain",
                data=base64.b64encode(data).decode(), sha256=hashlib.sha256(data).hexdigest())
    item = answer(aid, sid, attachments=[file])
    first = post(client, student, item)[0]
    replay = post(client, student, item)[0]
    assert replay == first and first["attachment_refs"] == [file["sha256"]]
    assert first["submission_version"] == 1
    assert post(client, other, item)[0]["status"] == "rejected"
    assert post(client, student, {**item, "payload": {**item["payload"], "content": "changed"}})[0]["status"] == "rejected"
    assert post(client, other, answer(aid, sid))[0]["code"] == "forbidden"
    assert post(client, other, tx("submission", sid, "DELETE"))[0]["code"] == "forbidden"
    assert post(client, other, answer(aid, uuid4(), "Answer B"))[0]["status"] == "accepted"
    assert post(client, outsider, tx("submission", sid, "GRADE_ASSIGNMENT", grade=90, version=1))[0]["code"] == "forbidden"
    assert post(client, outsider, tx("course", course, "UPDATE_COURSE", title="edit"))[0]["code"] == "forbidden"
    assert post(client, outsider, tx("module", aid, "UPDATE_MODULE", title="edit"))[0]["code"] == "forbidden"
    assert post(client, student, answer(aid, sid, attachments=[{**file, "size": 1}]))[0]["status"] == "rejected"
    assert post(client, student, answer(aid, sid, attachments=[{"name": "missing"}]))[0]["status"] == "rejected"
    assert session.get(Submission, sid).attachments == [file]
    assert session.get(Submission, sid).submitted_at.hour == 8
    path = "/assignments/my-submissions"
    assert client.get(path).status_code == 401
    assert client.get(path, headers=outsider).json() == []
    assert len(client.get(path, headers=educator).json()) == 2
    assert [s["content"] for s in client.get(path, headers=other).json()] == ["Answer B"]
    visible = client.get(path, headers=student)
    assert visible.json()[0]["attachments"] == [file]
    assert "no-store" in visible.headers["cache-control"]
    assert client.post("/sync", headers=student, json={"actor_id": str(uuid4()), "transactions": [item]}).status_code == 403


def test_missing_grade_then_retry_and_stale_grade(client, session, student_token_headers, educator_token_headers):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", version=1, grade=95, feedback="Good")
    missing = post(client, educator_token_headers, grade)[0]
    assert missing["retryable"] and missing["status"] == "rejected"
    assert session.get(TransactionLog, UUID(grade["transaction_id"])) is None
    post(client, student_token_headers, answer(aid, sid))
    assert post(client, educator_token_headers, grade)[0]["status"] == "accepted"
    assert post(client, student_token_headers, tx("submission", sid, "DELETE"))[0]["status"] == "rejected"
    assert post(client, student_token_headers, answer(aid, sid, "Changed"))[0]["code"] == "graded"
    with Session(session.get_bind()) as fresh:
        sub = fresh.get(Submission, sid)
        assert (sub.grade, sub.feedback, sub.content, sub.is_deleted) == (95, "Good", "Answer A", False)
        assert sub.sync_status == SyncStatus.conflict


def test_conflict_only_committed_and_resolvable(client, session, student_token_headers, educator_token_headers,
                                                 admin_token_headers):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    post(client, student_token_headers, answer(aid, sid), answer(aid, sid, "Answer B"))
    stale = tx("submission", sid, "GRADE_ASSIGNMENT", grade=50, version=1)
    assert post(client, educator_token_headers, stale)[0]["code"] == "stale_grade"
    path = f"/assignments/{aid}/submissions/{sid}/grade"
    assert client.put(path, headers=educator_token_headers, json={"grade": 50, "version": 1}).status_code == 409
    for text in ("Answer C", "Answer D"):
        result = post(client, student_token_headers, answer(aid, sid, text))[0]
        assert result["code"] == "version_conflict"
        assert result["server_content"] != text
        with Session(session.get_bind()) as fresh:
            row = fresh.get(Submission, sid)
            assert row.sync_status == SyncStatus.conflict and row.resolution_status is None
            assert row.conflict_payload["content"] == text
        resolved = client.post(f"/admin/conflicts/{sid}/resolve", headers=admin_token_headers,
                               json={"strategy": "accept_client",
                                     "conflict_transaction_id": result["transaction_id"]})
        assert resolved.status_code == 200 and resolved.json()["content"] == text


def test_rollback_does_not_cache_receipt(session, test_educator, monkeypatch):
    actor, cid = test_educator.id, uuid4()
    item = tx("course", cid, "UPDATE_COURSE", title="Offline")
    batch = SyncBatchRequest(transactions=[item])
    with monkeypatch.context() as patch:
        def fail():
            raise RuntimeError("forced commit failure")
        patch.setattr(session, "commit", fail)
        with pytest.raises(RuntimeError, match="forced commit failure"):
            process_sync_batch(session, actor, batch)
        session.rollback()
    assert session.get(Course, cid) is None
    with Session(session.get_bind()) as fresh:
        assert process_sync_batch(fresh, actor, batch).synced_count == 1
        assert fresh.get(Course, cid).title == "Offline"
        assert fresh.get(TransactionLog, UUID(item["transaction_id"])) is not None


def test_schema_gate_and_progress(client, educator_token_headers, student_token_headers):
    _, mid = author(client, educator_token_headers)
    item = tx("module_progress", mid, "COMPLETE_MODULE", isCompleted=True)
    unsupported = {**item, "schema_version": 99}
    skipped, accepted = post(client, student_token_headers, unsupported, item)
    assert skipped["status"] == "unsupported_schema_version"
    assert accepted["status"] == "accepted" and accepted["server_sequence"] > 0
    legacy = answer("assign-" + str(mid), uuid4())
    legacy["schema_version"] = 1
    assert post(client, student_token_headers, legacy)[0]["status"] == "accepted"
