"""Access to live coursework is separate from personal submission history."""
import asyncio
from datetime import datetime
from hashlib import sha256
import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from app.crud.submission_reads import grade_updates
from app.models import Cohort, CohortMember, CohortCourse, UserRole, FirstLogin
from test_sync_integrity import additional_user, answer, author, post, tx


@pytest.mark.parametrize("pair", [{"CAMPUS_MODE": True}, {"CAMPUS_SERVICE_ACCOUNT_TOKEN": "paired"}])
def test_enforcement_requires_single_authority(pair):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, COHORT_MODE="enforce", **pair)


def test_direct_and_paginated_paths_and_work_history(client, session, test_student,
                                                   educator_token_headers, student_token_headers,
                                                   admin_token_headers, monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")
    teacher, student = educator_token_headers, student_token_headers
    other = additional_user(session, UserRole.educator)
    cid, aid = author(client, teacher)
    private, private_task = author(client, other)
    route = f"/courses/{cid}"
    reads = [route, route + "/modules", route + "/modules/full", route + f"/modules/{aid}",
             route + "/assignments", route + f"/assignments/{aid}"]
    snapshot = "/auth/me/course-access"
    assert client.get(snapshot).status_code == 401
    assert client.get(snapshot, headers=admin_token_headers).status_code == 403
    assert client.get(snapshot, headers=student).json()["courses"] == []
    assert client.get("/courses/", headers=student).json() == []
    assert [c["id"] for c in client.get("/courses/", headers=teacher).json()] == [str(cid)]
    assert client.get(snapshot, headers=teacher).json()["courses"][0]["id"] == str(cid)
    for path in reads:
        assert client.get(path, headers=student).status_code == 403
        assert client.get(path, headers=other).status_code == 403
        assert client.get(path, headers=teacher).status_code == 200

    groups = [Cohort(code=code, name="الفوج " + code, status="active", term="2026") for code in ("A","B")]
    session.add_all(groups)
    session.flush()
    for group in groups:
        session.add(CohortMember(cohort_id=group.id, student_id=test_student.id))
        session.add(CohortCourse(cohort_id=group.id, course_id=cid))
    session.commit()
    assert client.delete(route, headers=teacher).status_code == 409
    access = client.get(snapshot, headers=student).json()
    assert access["complete"] and access["actor_id"] == str(test_student.id)
    assert [row["id"] for row in access["courses"]] == [str(cid)]
    assert len(access["courses"][0]["cohorts"]) == 2
    encoded = json.dumps([access["actor_id"], "enforce", access["courses"]],
                         ensure_ascii=False, separators=(",", ":")).encode()
    assert access["revision"] == sha256(encoded).hexdigest()
    for kind in ("modules", "assignments"):
        assert client.get(f"{route}/{kind}/{private_task}", headers=student).status_code == 404
    assert len(client.get("/courses/?limit=1", headers=student).json()) == 1
    assert client.get("/courses/?skip=1", headers=student).json() == []
    assert client.get(f"/courses/{private}", headers=student).status_code == 403
    for path in reads:
        assert client.get(path, headers=student).status_code == 200
    sid = uuid4()
    assert post(client, student, answer(aid, sid))[0]["status"] == "accepted"
    for group in groups:
        group.status = "archived"
    session.commit()
    assert client.get(snapshot, headers=student).json()["revision"] != access["revision"]
    assert client.get(route, headers=student).status_code == 403
    assert post(client, teacher, tx("submission", sid, "GRADE_ASSIGNMENT",
                                    version=1, grade=0))[0]["status"] == "accepted"
    for suffix in ("", "/metadata", f"/batch?ids={sid}"):
        assert client.get("/assignments/my-submissions" + suffix, headers=student).json()[0]["id"] == str(sid)
        assert not client.get("/assignments/my-submissions" + suffix, headers=other).json()
    assert grade_updates(session, test_student, datetime.min)[0]["grade"] == 0
    assert client.get("/assignments/my-submissions-stream", headers=other).status_code == 403


def test_pending_first_login_cannot_read_or_sync(client, test_student, student_token_headers, session):
    session.add(FirstLogin(user_id=test_student.id))
    session.commit()
    assert client.get("/courses/", headers=student_token_headers).status_code == 403
    assert client.post("/sync", headers=student_token_headers, json={"transactions":[]}).status_code == 403


def test_public_registration_does_not_grant_catalog_access(client, educator_token_headers, monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")
    course, _ = author(client, educator_token_headers)
    result = client.post("/auth/register", json=dict(full_name="New student", email="new@example.org",
                                                    password=uuid4().hex))
    assert result.status_code == 201
    assert client.get("/courses/").json() == []
    assert client.get(f"/courses/{course}").status_code == 403


def test_grade_stream_closes_when_token_expires(session, test_student, student_token_headers, monkeypatch):
    from app.routers import assignments
    from app.core.exceptions import AuthenticationError

    token = student_token_headers["Authorization"].split()[1]
    checked = []

    def check(value):
        checked.append(value)
        if len(checked) > 1:
            raise AuthenticationError("Token has expired")
        return original(value)

    async def no_wait(_):
        return None

    async def consume():
        stream = await assignments.stream_my_submissions_grades(test_student, session, token)
        assert "heartbeat" in await anext(stream.body_iterator)
        with pytest.raises(StopAsyncIteration):
            await anext(stream.body_iterator)

    original = assignments.get_current_user_claims
    monkeypatch.setattr(assignments, "get_current_user_claims", check)
    monkeypatch.setattr(assignments.asyncio, "sleep", no_wait)
    asyncio.run(consume())
    assert len(checked) == 2
