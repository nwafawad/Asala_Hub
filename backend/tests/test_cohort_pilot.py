"""Phase 7 rehearsal: a full pilot placement through the real API on SQLite and migrated PostgreSQL.

Assertions never include temporary or personal passwords or tokens. Retry results are compared by digest.
"""
from hashlib import sha256
import json
import os
import secrets
from uuid import uuid4

import bcrypt
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select
from sqlmodel.pool import StaticPool

from app.core import security
from app.core.config import settings
from app.core.database import get_session
from app.core.security import create_access_token
from app.main import app
from app.models import AdminActionType, User, UserRole
from app.models.audit import AdminAuditEvent
from test_sync_integrity import answer, author, post, tx
from test_sync_postgres import pg  # noqa: F401

ROOT = "/admin/cohorts"
CHANGES = "/admin/cohort-changes"
ACCESS = "/auth/me/course-access"


@pytest.fixture(params=["sqlite", "postgresql"])
def api(request, monkeypatch):
    """One session per request, as in production, against either database."""
    if request.param == "postgresql":
        if not os.getenv("ASALA_TEST_POSTGRES_URL"):
            pytest.skip("Needs disposable PostgreSQL")
        engine = request.getfixturevalue("pg")
    else:
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        SQLModel.metadata.create_all(engine)
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")

    def per_request():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = per_request
    try:
        with TestClient(app) as client:
            yield client, engine
    finally:
        app.dependency_overrides.pop(get_session, None)


@pytest.fixture
def cheap_hashing(monkeypatch):
    """Real bcrypt at the minimum cost so 46 imported accounts can sign in quickly."""
    real = bcrypt.gensalt
    monkeypatch.setattr(security.bcrypt, "gensalt", lambda rounds=4, prefix=b"2b": real(4, prefix))


def account(engine, role, name="Pilot User"):
    with Session(engine) as session:
        user = User(role=role, full_name=name, email=f"{uuid4().hex}@example.org", password_hash="disabled")
        session.add(user)
        session.commit()
        return {"Authorization": "Bearer " + create_access_token(subject=user.id, role=user.role)}, str(user.id)


def audits(engine, action):
    with Session(engine) as session:
        return len(session.exec(select(AdminAuditEvent.id).where(AdminAuditEvent.action_type == action)).all())


def digest(data):
    return sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def import_students(client, admin, rows):
    """Upload, then retry as if the first reply was lost. The retry must return the same result."""
    data = ("full_name,email\n" + "".join(f"{name},{email}\n" for name, email in rows)).encode()
    key = secrets.token_hex(32)

    def send():
        response = client.post("/admin/users/bulk-import", headers=admin, data={"recovery_key": key},
                               files={"file": ("pilot.csv", data, "text/csv")})
        assert response.status_code == 200
        return response.json()

    first = send()
    assert digest(send()) == digest(first)
    assert (first["success_count"], first["skipped_count"]) == (len(rows), 0)
    return first["created_users"]


def sign_in(client, user):
    """First personal password, then a normal sign-in. Returns the account's own bearer header."""
    personal = secrets.token_urlsafe(12)
    changed = client.post("/auth/first-password", json={
        "email": user["email"], "temporary_password": user["temporary_password"], "new_password": personal})
    assert changed.status_code == 204
    login = client.post("/auth/login", data={"username": user["email"], "password": personal})
    client.cookies.clear()
    assert login.status_code == 200
    return {"Authorization": "Bearer " + login.json()["access_token"]}


def create_group(client, admin, code):
    response = client.post(ROOT, headers=admin, json={"code": code, "name": code, "term": "2026"})
    assert response.status_code == 201
    return response.json()


def review(client, admin, change):
    response = client.post(CHANGES + "/preview", headers=admin, json=change)
    assert response.status_code == 200, response.text
    return response.json()


def confirm(client, admin, **change):
    impact = review(client, admin, change)
    body = {"change": change, "operation_id": str(uuid4()), "review_token": impact["review_token"]}
    result = client.post(CHANGES + "/apply", headers=admin, json=body)
    assert result.status_code == 200, result.text
    return impact, result.json(), body


def members(client, admin, group_id):
    rows = client.get(f"{ROOT}/{group_id}/members", headers=admin).json()
    return {(row["id"], row["status"]) for row in rows}


def test_pilot_placement_rehearsal(api, cheap_hashing):
    client, engine = api
    admin, _ = account(engine, UserRole.admin, "Pilot Admin")
    owner_a, _ = account(engine, UserRole.educator, "Teacher A")
    owner_b, _ = account(engine, UserRole.educator, "Teacher B")
    course_owners = (owner_a, owner_a, owner_b, owner_b, owner_b)
    courses = [str(author(client, owner)[0]) for owner in course_owners]
    owner_of = dict(zip(courses, course_owners))
    core, fifth = courses[:4], courses[4]
    picker = {row["id"] for row in client.get("/admin/cohort-courses", headers=admin).json()}
    assert picker == set(courses)

    rows = [("Amal Hassan" if i < 2 else f"Student {i:02d}", f"pilot{i:02d}@example.org") for i in range(45)]
    created = import_students(client, admin, rows)
    assert audits(engine, AdminActionType.bulk_accounts_created) == 1

    group = create_group(client, admin, "PILOT7")
    roster = ("email\n" + "".join(email + "\n" for _, email in rows)).encode()
    matched = client.post(f"{ROOT}/{group['id']}/members/preview-import", headers=admin,
                          files={"file": ("roster.csv", roster, "text/csv")}).json()
    assert matched["errors"] == []
    ids = [row["id"] for row in matched["matched"]]
    assert sorted(ids) == sorted(user["id"] for user in created)

    # One reviewed action places 45 students and links four courses from two owners.
    impact, result, body = confirm(client, admin, cohort_id=group["id"], revision=group["revision"],
                                   member_ids=ids, enable_courses=core, status="active")
    assert (impact["gained"], impact["lost"], len(impact["students"])) == (180, 0, 45)
    replay = client.post(CHANGES + "/apply", headers=admin, json=body)
    assert replay.status_code == 200 and replay.json() == result
    assert audits(engine, AdminActionType.cohort_changed) == 2  # creation and one placement
    linked = client.get(f"{ROOT}/{group['id']}/courses", headers=admin).json()
    assert sorted(row["id"] for row in linked) == sorted(core)

    def registers(expected, size):
        for cid in expected:
            page = client.get(f"/courses/{cid}/roster", headers=owner_of[cid], params={"limit": 100}).json()
            distinct = {row["student_id"] for row in page["students"]}
            assert page["total"] == len(distinct) == len(page["students"]) == size
            assert distinct == set(tokens)
            assert [row["full_name"] for row in page["students"]].count("Amal Hassan") == 2

    tokens = {user["id"]: sign_in(client, user) for user in created}

    def views(expected):
        for headers in tokens.values():
            snapshot = client.get(ACCESS, headers=headers).json()
            assert sorted(row["id"] for row in snapshot["courses"]) == sorted(expected)
            assert sorted(row["id"] for row in client.get("/courses/", headers=headers).json()) == sorted(expected)

    registers(core, 45)
    views(core)
    assert client.get(f"/courses/{core[0]}/roster", headers=owner_b).status_code == 403
    assert client.get(f"/courses/{core[2]}/roster", headers=owner_a).status_code == 403

    # A late joiner, then a fifth course for everyone.
    late = import_students(client, admin, [("Late Joiner", "pilot45@example.org")])[0]
    tokens[late["id"]] = sign_in(client, late)
    assert client.get(ACCESS, headers=tokens[late["id"]]).json()["courses"] == []
    impact, result, _ = confirm(client, admin, cohort_id=group["id"], revision=result["revision"],
                                member_ids=[late["id"]])
    assert (impact["gained"], impact["lost"]) == (4, 0)
    assert sorted(row["id"] for row in client.get(ACCESS, headers=tokens[late["id"]]).json()["courses"]) == sorted(core)
    registers(core, 46)
    impact, result, _ = confirm(client, admin, cohort_id=group["id"], revision=result["revision"],
                                enable_courses=[fifth])
    assert (impact["gained"], impact["lost"], impact["retained"]) == (46, 0, 184)
    registers(courses, 46)
    views(courses)
    assert audits(engine, AdminActionType.cohort_changed) == 4


def test_graded_answer_survives_overlap_removal_and_stale_transfer(api):
    client, engine = api
    admin, _ = account(engine, UserRole.admin)
    owner, _ = account(engine, UserRole.educator)
    learner, learner_id = account(engine, UserRole.student, "Learner")
    peer, peer_id = account(engine, UserRole.student, "Peer")
    cid, aid = author(client, owner)
    first, second = create_group(client, admin, "OVERLAP-A"), create_group(client, admin, "OVERLAP-B")
    _, placed, _ = confirm(client, admin, cohort_id=first["id"], revision=1, member_ids=[learner_id],
                           enable_courses=[str(cid)], status="active")
    _, other, _ = confirm(client, admin, cohort_id=second["id"], revision=1, member_ids=[peer_id],
                          enable_courses=[str(cid)], status="active")

    # A transfer reviewed before the destination changed must fail without touching either membership.
    transfer = dict(cohort_id=first["id"], revision=placed["revision"], member_ids=[learner_id],
                    transfer_to=second["id"])
    token = review(client, admin, transfer)["review_token"]
    renamed = client.patch(f"{ROOT}/{second['id']}", headers=admin,
                           json={"code": "OVERLAP-B", "name": "Renamed", "term": "2026", "revision": other["revision"]})
    assert renamed.status_code == 200
    stale = client.post(CHANGES + "/apply", headers=admin,
                        json={"change": transfer, "operation_id": str(uuid4()), "review_token": token})
    assert stale.status_code == 409
    assert members(client, admin, first["id"]) == {(learner_id, "active")}
    assert members(client, admin, second["id"]) == {(peer_id, "active")}

    impact, _, _ = confirm(client, admin, cohort_id=second["id"], revision=renamed.json()["revision"],
                           member_ids=[learner_id])
    assert (impact["gained"], impact["retained"]) == (0, 1)
    sid = uuid4()
    assert post(client, learner, answer(aid, sid))[0]["status"] == "accepted"
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", version=1, grade=80)
    assert post(client, owner, grade)[0]["status"] == "accepted"

    def withdraw(group):
        revision = client.get(f"{ROOT}/{group['id']}", headers=admin).json()["revision"]
        return confirm(client, admin, cohort_id=group["id"], revision=revision,
                       member_ids=[learner_id], member_status="withdrawn")[0]

    impact = withdraw(first)
    assert (impact["lost"], impact["retained"]) == (0, 1)
    assert client.get(f"/courses/{cid}", headers=learner).status_code == 200
    assert [len(row["cohorts"]) for row in client.get(ACCESS, headers=learner).json()["courses"]] == [1]
    history = client.get("/assignments/my-submissions", headers=learner).json()
    assert [(row["id"], row["grade"]) for row in history] == [(str(sid), 80)]

    impact = withdraw(second)
    assert (impact["lost"], impact["retained"]) == (1, 0)
    assert client.get(f"/courses/{cid}", headers=learner).status_code == 403
    assert client.get(ACCESS, headers=learner).json()["courses"] == []
    denied = post(client, learner, answer(aid, uuid4(), "New work"))[0]
    assert denied["status"] == "rejected" and denied["code"] == "enrollment_required"
    assert client.get(f"/courses/{cid}", headers=peer).status_code == 200
    for headers in (learner, owner):
        history = client.get("/assignments/my-submissions", headers=headers).json()
        assert [(row["id"], row["grade"]) for row in history] == [(str(sid), 80)]
