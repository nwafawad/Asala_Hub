"""Cohort administration requires explicit review and admin access."""

from uuid import UUID, uuid4

import pytest
from sqlmodel import select

from app.core.config import settings
from app.models import AccountStatus, CohortMember, Course, User, UserRole

GROUP = {"code": " se1 ", "name": "Year One", "term": "2026"}
ROOT = "/admin/cohorts"
CHANGES = "/admin/cohort-changes"
PICKER = "/admin/cohort-courses"


@pytest.fixture(autouse=True)
def prepare(monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "prepare")


def test_admin_only_and_disabled_mode(client, admin_token_headers, student_token_headers,
                                      educator_token_headers, monkeypatch):
    item = f"{ROOT}/{uuid4()}"
    calls = [
        ("GET", ROOT), ("POST", ROOT), ("GET", item), ("PATCH", item),
        ("GET", item + "/members"), ("GET", item + "/courses"), ("GET", PICKER),
        ("POST", item + "/members/preview-import"), ("POST", CHANGES + "/preview"),
        ("POST", CHANGES + "/apply"),
    ]
    for headers in (student_token_headers, educator_token_headers):
        for method, path in calls + [("GET", "/admin/cohort-mode")]:
            assert client.request(method, path, headers=headers).status_code == 403
    monkeypatch.setattr(settings, "COHORT_MODE", "off")
    assert client.get("/admin/cohort-mode", headers=admin_token_headers).json() == {"mode": "off"}
    for method, path in calls:
        assert client.request(method, path, headers=admin_token_headers).status_code == 404


def test_admin_reviews_activation_and_replays_once(client, session, admin_token_headers,
                                                   test_student, test_educator):
    auth = admin_token_headers
    assert client.get("/admin/cohort-mode", headers=auth).json() == {"mode": "prepare"}
    assert client.get(f"{ROOT}/{uuid4()}", headers=auth).status_code == 404
    result = client.post(ROOT, headers=auth, json=GROUP)
    assert result.status_code == 201
    group = result.json()
    assert (group["code"], group["status"], group["revision"]) == ("SE1", "draft", 1)
    assert client.post(ROOT, headers=auth, json=GROUP).status_code == 409
    item = f"{ROOT}/{group['id']}"
    assert client.get(ROOT, headers=auth).json() == [group]
    assert client.get(item, headers=auth).json() == group
    edited = dict(GROUP, name="Engineering", revision=1)
    assert client.patch(item, headers=auth, json=edited).json()["revision"] == 2
    assert client.patch(item, headers=auth, json=edited).status_code == 409

    subjects = [Course(educator_id=test_educator.id, title=title, description="", is_deleted=title == "Old")
                for title in ("Database", "Mathematics", "Old")]
    session.add_all(subjects)
    session.commit()
    available = client.get(PICKER, headers=auth).json()
    assert available == [
        {"id": str(course.id), "title": course.title, "educator_name": test_educator.full_name}
        for course in subjects[:2]
    ]
    assert client.get(PICKER + "?limit=1&skip=1", headers=auth).json() == available[1:]
    assert client.get(PICKER, headers=auth, params={"search": "DATA"}).json() == available[:1]
    assert client.get(PICKER, headers=auth, params={"search": test_educator.full_name}).json() == available
    assert client.get(PICKER, headers=auth, params={"search": "%"}).json() == []
    assert client.get(ROOT + "?limit=101", headers=auth).status_code == 422
    assert client.get(ROOT + "?skip=-1", headers=auth).status_code == 422

    edit = {"cohort_id": group["id"], "revision": 2, "member_ids": [str(test_student.id)],
            "enable_courses": [course["id"] for course in available], "status": "active"}
    impact = client.post(CHANGES + "/preview", headers=auth, json=edit).json()
    assert impact["gained"] == 2
    assert impact["students"][0]["id"] == str(test_student.id)
    assert client.get(item + "/members", headers=auth).json() == []
    assert client.get(item + "/courses", headers=auth).json() == []
    apply = {"change": edit, "operation_id": str(uuid4()), "review_token": impact["review_token"]}
    result = client.post(CHANGES + "/apply", headers=auth, json=apply).json()
    assert result["revision"] == 3
    assert client.post(CHANGES + "/apply", headers=auth, json=apply).json() == result
    assert client.get(item + "/members", headers=auth).json() == [
        {"id": str(test_student.id), "full_name": test_student.full_name, "email": test_student.email,
         "status": "active", "account_status": "active"}
    ]
    assert client.get(item + "/courses", headers=auth).json() == available


def test_csv_matches_existing_students_only(client, session, admin_token_headers, test_student, test_educator):
    auth = admin_token_headers
    group = client.post(ROOT, headers=auth, json=GROUP).json()
    path = f"{ROOT}/{group['id']}/members/preview-import"

    def upload(contents):
        return client.post(path, headers=auth, files={"file": ("group.csv", contents, "text/csv")})

    for email in ("Same@example.org", "same@example.org", "paused@example.org", "former@example.org"):
        student = User(full_name="Sample", email=email, password_hash="disabled", role=UserRole.student,
                       status=AccountStatus.suspended if email.startswith("paused") else AccountStatus.active)
        session.add(student)
    session.flush()
    session.add(CohortMember(student_id=student.id, cohort_id=UUID(group["id"]), status="withdrawn"))
    session.commit()
    before = session.exec(select(User.id, User.password_hash)).all()
    response = upload((
        f"\ufeffEmail\n{test_student.email.upper()}\n{test_student.email}\nunknown@example.org\n"
        f"same@example.org\npaused@example.org\n{test_educator.email}\nformer@example.org\n"
    ).encode())
    assert response.status_code == 200
    assert response.json() == {
        "matched": [{"id": str(test_student.id), "email": test_student.email, "full_name": test_student.full_name}],
        "errors": [{"row": index, "reason": reason} for index, reason in enumerate(
            ["duplicate", "missing", "ambiguous", "suspended", "role", "existing"], start=2)],
    }
    assert session.exec(select(User.id, User.password_hash)).all() == before
    assert session.exec(select(CohortMember.status)).one() == "withdrawn"
    for bad in (b"full_name\nSample", b"email,Email\na,b", b"email\n\xff", b"email\na,b",
                b"email\n" + b"a@example.org\n" * 5001):
        assert upload(bad).status_code == 422
    assert upload(b"x" * (2 * 1024 * 1024 + 1)).status_code == 413
