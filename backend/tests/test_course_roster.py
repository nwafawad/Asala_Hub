"""Current enrollment is distinct by account, never by name or submission."""
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import event

from app.core.config import settings
from app.crud import admin
from app.models import AccountStatus, Cohort, CohortCourse, CohortMember, Course, User, UserRole
from test_sync_integrity import additional_user


def learner(email, name="Same name", status=AccountStatus.active):
    return User(email=email + "@example.org", full_name=name, password_hash="disabled",
                role=UserRole.student, status=status)


def group(code, *courses, status="active", enabled=True):
    row = Cohort(code=code, name=code, status=status, term="2026")
    links = [CohortCourse(cohort_id=row.id, course_id=course.id, enabled=enabled) for course in courses]
    return [row, *links]


def membership(group, student, status="active"):
    return CohortMember(cohort_id=group.id, student_id=student.id, status=status)


@pytest.mark.parametrize("mode", ["prepare", "enforce"])
def test_roster_requires_ownership_and_scopes_each_source(
    session, client, test_educator, test_student, educator_token_headers,
    student_token_headers, admin_token_headers, monkeypatch, mode,
):
    owner = educator_token_headers
    other = additional_user(session, UserRole.educator)
    course = Course(title="Subject", educator_id=test_educator.id, description="")
    second = Course(title="Separate", educator_id=test_educator.id, description="")
    students = [learner("one"), learner("two")]
    suspended = learner("inactive", status=AccountStatus.suspended)
    a, b, empty, unrelated, disabled, archived = groups = [
        group("A", course), group("B", course), group("C", course), group("Private", second),
        group("Disabled", course, enabled=False), group("Archived", course, status="archived"),
    ]
    session.add_all([course, second, *students, suspended, *(row for rows in groups for row in rows)])
    session.add_all([
        membership(a[0], students[0]), membership(b[0], students[0]), membership(b[0], students[1]),
        membership(a[0], suspended), membership(a[0], test_student, "withdrawn"),
        membership(b[0], test_student, "suspended"), membership(empty[0], test_student, "completed"),
        membership(unrelated[0], test_student), membership(unrelated[0], students[0]),
        membership(disabled[0], test_student), membership(archived[0], test_student),
    ])
    session.commit()
    path = f"/courses/{course.id}/roster"
    monkeypatch.setattr(settings, "COHORT_MODE", "off")
    assert client.get(path).status_code == 401
    disabled = client.get(path, headers=owner)
    assert disabled.status_code == 404 and disabled.json()["code"] == "ROSTER_DISABLED"
    monkeypatch.setattr(settings, "COHORT_MODE", mode)
    for headers in (other, student_token_headers, {**owner, "X-Asala-Actor": str(uuid4())}):
        assert client.get(path, headers=headers).status_code == 403

    def roster(**params):
        response = client.get(path, params=params, headers={**owner, "X-Asala-Actor": str(test_educator.id)})
        assert response.status_code == 200, response.text
        assert all(item not in response.text for item in ("Private", "Archived", "Disabled", "inactive@"))
        return response.json()

    result = roster()
    assert client.get(path, headers=admin_token_headers).json() == result
    assert result["total"] == 2
    assert result["course_id"] == str(course.id)
    assert [row["name"] for row in result["cohorts"]] == ["A", "B", "C"]
    assert [s["student_id"] for s in result["students"]] == sorted(str(s.id) for s in students)
    assert [(row["code"], row["term"]) for row in result["cohorts"]] == [(c, "2026") for c in "ABC"]
    assert roster(cohort_id=unrelated[0].id)["total"] == 0
    assert roster(search=test_student.email)["students"] == []
    assert roster(search="%")["total"] == 0
    assert roster(search=" SAME ")["total"] == 2
    assert roster(cohort_id=a[0].id, search="TWO@")["total"] == 0
    assert roster(cohort_id=a[0].id, search="ONE@")["students"] == [
        dict(student_id=str(students[0].id), full_name="Same name", email=students[0].email,
             cohort_ids=[str(a[0].id), str(b[0].id)]),
    ]
    pages = [roster(skip=n, limit=1) for n in range(3)]
    assert all(page["revision"] == result["revision"] and page["total"] == 2 for page in pages)
    assert [s for page in pages for s in page["students"]] == result["students"]
    for params in ({"skip": -1}, {"skip": 2**63}, {"limit": 0}, {"limit": 101}, {"search": "a" * 201}):
        assert client.get(path, params=params, headers=owner).status_code == 422
    students[1].updated_at += timedelta(minutes=1)
    students[1].password_hash = "changed"
    session.commit()
    assert roster()["revision"] == result["revision"]
    for field, value in (("full_name", "New name"), ("email", "new@example.org")):
        old = getattr(students[1], field)
        setattr(students[1], field, value)
        session.commit()
        assert roster(limit=1)["revision"] != result["revision"]
        setattr(students[1], field, old)
        session.commit()
        assert roster()["revision"] == result["revision"]
    a[1].enabled = False
    session.commit()
    reduced = roster()
    assert reduced["revision"] != result["revision"]
    assert reduced["total"] == 2
    students[1].status = AccountStatus.suspended
    session.commit()
    assert roster()["total"] == 1
    course.is_deleted = True
    session.commit()
    assert client.get(path, headers=admin_token_headers).status_code == 404


@pytest.mark.parametrize("mode", ["prepare", "enforce"])
def test_admin_counts_distinct_pairs_with_sources_and_no_activity(
    session, client, admin_token_headers, test_student, test_educator, monkeypatch, mode,
):
    monkeypatch.setattr(settings, "COHORT_MODE", mode)
    unplaced, suspended = learner("none"), learner("inactive", status=AccountStatus.suspended)
    courses = [Course(title=str(i), educator_id=test_educator.id, description="") for i in range(9)]
    courses[7].is_deleted = True
    a = group("A", *courses[:8])
    b = group("B", *courses[:7])
    c = group("C", *courses)
    session.add_all([*courses, *a, *b, *c, unplaced, suspended])
    session.add_all([membership(a[0], test_student), membership(b[0], test_student),
                     membership(c[0], suspended), membership(c[0], unplaced, "completed")])
    session.commit()
    stats = client.get("/admin/dashboard-stats", headers=admin_token_headers).json()
    assert stats["cohort_mode"] == mode
    assert stats["total_students"] == 3 and stats["suspended_students"] == 1
    assert stats["placed_students"] == stats["unplaced_students"] == 1
    users = client.get("/admin/users", headers=admin_token_headers).json()
    directory = {u["id"]: u for u in users}
    current = directory[str(test_student.id)]
    assert current["cohort_mode"] == mode
    assert (current["course_count"], current["submission_count"]) == (7, 0)
    assert directory[str(test_educator.id)]["course_count"] == 8
    for user in (unplaced, suspended):
        assert directory[str(user.id)]["course_count"] == 0
    detail = client.get(f"/admin/users/{test_student.id}", headers=admin_token_headers).json()
    assert detail["course_count"] == 7 and len(detail["courses"]) == 5
    for course in detail["courses"]:
        assert course["id"] not in (str(courses[7].id), str(courses[8].id))
        assert [source["name"] for source in course["cohorts"]] == ["A", "B"]
    monkeypatch.setattr(settings, "COHORT_MODE", "off")
    detail = client.get(f"/admin/users/{test_student.id}", headers=admin_token_headers).json()
    assert detail["cohort_mode"] == "off" and detail["course_count"] == 8
    assert all(not c["cohorts"] for c in detail["courses"])


def test_roster_and_directory_have_fixed_query_budgets(
    session, client, test_educator, educator_token_headers, monkeypatch,
):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")
    course = Course(title="Subject", educator_id=test_educator.id, description="")
    first, second = group("First", course), group("Second", course)
    students = [learner(f"learner{i}") for i in range(101)]
    session.add_all([course, *students, *first, *second])
    session.add_all([membership(rows[0], student) for rows in (first, second) for student in students])
    session.commit()
    route = f"/courses/{course.id}/roster"
    queries = []

    @event.listens_for(session.get_bind(), "before_cursor_execute")
    def count_queries(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().startswith("SELECT"):
            queries.append(statement)

    for size in (1, 10, 100):
        queries.clear()
        page = client.get(route, headers=educator_token_headers, params={"limit": size}).json()
        assert len(page["students"]) == size and page["total"] == 101
        assert len(queries) <= 4
        queries.clear()
        assert len(admin.get_users_for_admin(session, limit=size)) == size
        assert len(queries) <= 4
