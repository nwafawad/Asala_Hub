"""Account provisioning consistency and directory query regressions."""
from uuid import uuid4

import pytest
from sqlalchemy import event
from sqlmodel import select

from app.crud import admin
from app.models import Assignment, Course, Submission, SyncStatus, User, UserRole
from app.schemas.admin import AdminUserCreatePayload
from app.services import admin_accounts


def test_page_counts_and_preview_totals(session, test_educator, test_student):
    educator, student = test_educator.id, test_student.id
    for i in range(7):
        course = Course(educator_id=educator, title=f"Class {i}", description="")
        task = Assignment(course_id=course.id, title=f"Work {i}", description="")
        session.add_all([course, task, Submission(assignment_id=task.id, student_id=student,
                                                  content="Essay", sync_status=SyncStatus.synced)])
    session.add_all([User(email=f"{uuid4()}@example.org", full_name="Learner",
                          role=UserRole.student, password_hash="disabled") for _ in range(98)])
    session.commit()
    reads = []

    @event.listens_for(session.get_bind(), "before_cursor_execute")
    def count_reads(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().startswith("SELECT"):
            reads.append(statement)

    for size in (1, 10, 100):
        reads.clear()
        page = admin.get_users_for_admin(session, limit=size)
        assert len(page) == size and len(reads) <= 4
    learner = next(u for u in page if u.id == student)
    assert (learner.course_count, learner.submission_count) == (7, 7)
    detail = admin.get_user_detail_for_admin(session, student)
    assert len(detail.courses) == len(detail.recent_submissions) == 5
    assert (detail.course_count, detail.submission_count) == (7, 7)
    teaching = admin.get_user_detail_for_admin(session, educator)
    assert teaching.course_count == 7 and len(teaching.courses) == 5
    assert [c.id for c in teaching.courses] == [c.id for c in detail.courses]


@pytest.mark.parametrize("bulk", [True, False])
def test_audit_failure_rolls_back_accounts(session, test_admin, monkeypatch, bulk):
    email = "novice@example.org"

    def fail(*args, **kwargs):
        raise RuntimeError("audit failed")

    monkeypatch.setattr(admin_accounts, "create_audit_event", fail)
    with pytest.raises(RuntimeError, match="audit failed"):
        if bulk:
            data = f"full_name,email\nNew User,{email}\nSecond User,another@example.org\n".encode()
            admin_accounts.bulk_import_users_by_admin(session, data, test_admin)
        else:
            payload = AdminUserCreatePayload(full_name="New User", email=email)
            admin_accounts.create_user_by_admin(session, payload, test_admin)
    session.rollback()
    assert session.exec(select(User).where(User.email.in_([email, "another@example.org"]))).all() == []


def test_custom_reset_requires_a_password(client, test_student, admin_token_headers, session):
    before = test_student.password_hash
    response = client.post(f"/admin/users/{test_student.id}/reset-password",
                           json={"mode": "custom"}, headers=admin_token_headers)
    assert response.status_code == 422
    session.refresh(test_student)
    assert test_student.password_hash == before and not test_student.must_change_password


def test_csv_validates_rows_and_skips_existing(session, test_admin):
    data = ("full_name,email,role\n"
            f"Existing,{test_admin.email.upper()},student\n"
            "Learner,learner@example.org,student\n"
            "Duplicate,LEARNER@example.org,student\n"
            "Invalid,invalid@,student\n"
            "Unknown,unknown@example.org,unknown\n")
    result = admin_accounts.bulk_import_users_by_admin(session, data.encode(), test_admin)
    assert (result.total_rows, result.success_count, result.skipped_count) == (5, 1, 4)
    assert [error.row_number for error in result.errors] == [1, 3, 4, 5]
    assert result.created_users[0].email == "learner@example.org"


def test_directory_search_treats_wildcards_as_text(session, test_student):
    test_student.full_name = "Class_100% / Learner"
    session.commit()
    for term in ("Class_100%", "% /", "_100"):
        assert [row.id for row in admin.get_users_for_admin(session, search=term)] == [test_student.id]
    assert not admin.get_users_for_admin(session, search="Class%Learner")


def test_blank_custom_password_cannot_create_or_lock_out_an_account(
    client, session, test_student, admin_token_headers,
):
    payload = {"mode": "custom", "custom_password": "      "}
    before = test_student.password_hash
    reset = client.post(f"/admin/users/{test_student.id}/reset-password",
                        json=payload, headers=admin_token_headers)
    assert reset.status_code == 422
    session.refresh(test_student)
    assert test_student.password_hash == before
    create = client.post("/admin/users", headers=admin_token_headers,
                         json={**payload, "full_name": "Student", "email": "new@example.org"})
    assert create.status_code == 422
    assert session.exec(select(User).where(User.email == "new@example.org")).first() is None
