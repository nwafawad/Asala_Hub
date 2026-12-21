"""Reviewed changes must preserve other paths to each student's courses."""
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from sqlmodel import Session, select

from app.core.config import settings
from app.core.exceptions import DomainException
from app.models import Cohort, CohortCourse, CohortMember, CohortReceipt, Course, User, UserRole
from app.models.audit import AdminAuditEvent
from app.schemas.cohorts import CohortChange, CohortCreate
from app.scripts.cohort_readiness import readiness
from app.services.cohorts import apply_change, create_cohort, preview
from test_sync_postgres import pg  # noqa: F401


@pytest.fixture(autouse=True)
def prepare_mode(monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "prepare")


def setup_school(session):
    def person(role):
        return User(role=role, full_name="Sample", email=f"{uuid4()}@example.org", password_hash="disabled")

    admin, owner = person(UserRole.admin), person(UserRole.educator)
    first, second = person(UserRole.student), person(UserRole.student)
    session.add_all([admin, owner, first, second])
    session.flush()
    courses = [Course(title=name, description="", educator_id=owner.id) for name in ("Math", "Databases", "Statistics")]
    session.add_all(courses)
    session.commit()
    return admin, first.id, second.id, [course.id for course in courses]


def draft(session, admin, code):
    return create_cohort(session, admin, CohortCreate(code=code, name=code, term="2026"))


def change(group, **kwargs):
    return CohortChange(cohort_id=group.id, revision=group.revision, **kwargs)


def confirm(session, admin, edit):
    impact = preview(session, admin, edit)
    apply_change(session, admin, edit, uuid4(), impact["review_token"])
    return impact


def test_group_changes_ignore_nonstudent_grants(session, client, admin_token_headers):
    admin, first, second, (math, databases, _) = setup_school(session)
    core = draft(session, admin, "CORE")
    confirm(session, admin, change(core, member_ids=[first, second], enable_courses=[math]))
    session.get(User, first).role = UserRole.educator
    session.commit()

    for action, counts in [
        (dict(status="active"), (1, 0, 0)),
        (dict(enable_courses=[databases]), (1, 0, 1)),
        (dict(disable_courses=[math]), (0, 1, 1)),
    ]:
        impact = confirm(session, admin, change(core, **action))
        assert (impact["gained"], impact["lost"], impact["retained"]) == counts
        assert impact["unplaced"] == 0
        assert dict(id=str(first), name="Sample", gained=0, lost=0, retained=0, unplaced=False) in impact["students"]

    members = client.get(f"/admin/cohorts/{core.id}/members", headers=admin_token_headers).json()
    assert {member["id"] for member in members} == {str(first), str(second)}
    roster = client.get(f"/courses/{databases}/roster", headers=admin_token_headers).json()
    assert [row["student_id"] for row in roster["students"]] == [str(second)]
    report = readiness(session)
    assert (report["placed_students"], report["unplaced_students"]) == (1, 0)


def test_nonstudent_cannot_supply_activation_or_receive_membership_changes(session):
    admin, first, second, courses = setup_school(session)
    core, lab = draft(session, admin, "CORE"), draft(session, admin, "LAB")
    confirm(session, admin, change(core, member_ids=[first], enable_courses=courses, status="active"))
    confirm(session, admin, change(lab, member_ids=[second], enable_courses=courses, status="active"))
    session.get(User, first).role = UserRole.educator
    session.commit()

    invalid = [change(core, member_ids=[first], member_status=status)
               for status in ("active", "suspended", "completed")]
    invalid.extend([
        change(core, status="active"),
        change(core, member_ids=[first], transfer_to=lab.id),
        change(lab, member_ids=[first]),
        change(lab, member_ids=[first], member_status="withdrawn"),
        change(core, member_ids=[uuid4()], member_status="withdrawn"),
        change(core, member_ids=[uuid4()]),
    ])
    for edit in invalid:
        with pytest.raises(DomainException) as exc:
            preview(session, admin, edit)
        assert exc.value.status_code == 422


def test_withdraw_nonstudent_and_retry(session):
    admin, first, _, courses = setup_school(session)
    core = draft(session, admin, "CORE")
    confirm(session, admin, change(core, member_ids=[first], enable_courses=courses, status="active"))
    session.get(User, first).role = UserRole.educator
    session.commit()
    edit = change(core, member_ids=[first], member_status="withdrawn")
    impact = preview(session, admin, edit)
    assert impact["students"] == [dict(id=str(first), name="Sample", gained=0, lost=0, retained=0, unplaced=False)]
    operation = uuid4()
    result = apply_change(session, admin, edit, operation, impact["review_token"])
    assert apply_change(session, admin, edit, operation, impact["review_token"]) == result
    assert core.revision == edit.revision + 1
    assert session.exec(select(CohortMember.status)).one() == "withdrawn"


def test_role_change_invalidates_review_even_without_grants(session):
    admin, first, _, courses = setup_school(session)
    core = draft(session, admin, "CORE")
    confirm(session, admin, change(core, member_ids=[first]))
    edit = change(core, enable_courses=courses)
    token = preview(session, admin, edit)["review_token"]
    session.get(User, first).role = UserRole.educator
    session.commit()
    with pytest.raises(DomainException) as exc:
        apply_change(session, admin, edit, uuid4(), token)
    assert exc.value.status_code == 409
    assert not session.exec(select(CohortCourse.id)).all()
    assert confirm(session, admin, edit)["unplaced"] == 0


def test_transfer_retains_shared_subject_and_commits_both_memberships(session):
    admin, first, second, (math, databases, stats) = setup_school(session)
    core, lab = draft(session, admin, "CORE"), draft(session, admin, "LAB")
    initial = confirm(session, admin, change(core, member_ids=[first, second], status="active",
                                             enable_courses=[math, databases]))
    assert initial["gained"] == 4
    confirm(session, admin, change(lab, member_ids=[second], status="active", enable_courses=[databases, stats]))
    transfer = change(core, member_ids=[first], transfer_to=lab.id)
    review = preview(session, admin, transfer)
    assert (review["gained"], review["lost"]) == (1, 1)
    assert review["retained"] >= 1
    states = select(CohortMember.cohort_id, CohortMember.status).where(CohortMember.student_id == first)
    assert dict(session.exec(states).all()) == {core.id: "active"}
    apply_change(session, admin, transfer, uuid4(), review["review_token"])
    assert dict(session.exec(states).all()) == {core.id: "withdrawn", lab.id: "active"}
    # The second learner still has Databases through the lab.
    impact = confirm(session, admin, change(core, status="archived"))
    assert impact["lost"] == 1


def test_grant_from_another_cohort_invalidates_preview(session):
    admin, first, _, (math, _, _) = setup_school(session)
    core, lab = draft(session, admin, "CORE"), draft(session, admin, "LAB")
    edit = change(core, member_ids=[first], status="active", enable_courses=[math])
    review = preview(session, admin, edit)
    assert review["gained"] == 1
    confirm(session, admin, change(lab, member_ids=[first], status="active", enable_courses=[math]))
    with pytest.raises(DomainException) as exc:
        apply_change(session, admin, edit, uuid4(), review["review_token"])
    assert exc.value.status_code == 409
    session.rollback()
    assert core.status == "draft"
    assert preview(session, admin, edit)["gained"] == 0


def test_only_the_reviewed_change_can_replay(session):
    admin, first, second, courses = setup_school(session)
    core = draft(session, admin, "CORE")
    edit = change(core, member_ids=[first], enable_courses=courses, status="active")
    token = preview(session, admin, edit)["review_token"]
    operation = uuid4()
    result = apply_change(session, admin, edit, operation, token)
    assert apply_change(session, admin, edit, operation, token) == result
    other = edit.model_copy(update={"member_ids": [second]})
    with pytest.raises(DomainException) as exc:
        apply_change(session, admin, other, operation, token)
    assert exc.value.status_code == 409
    session.rollback()
    assert session.exec(select(CohortReceipt.id)).one() == operation
    assert session.exec(select(CohortMember.student_id)).one() == first
    assert len(session.exec(select(AdminAuditEvent.id)).all()) == 2


def test_activation_rejects_invalid_members_and_missing_courses(session):
    admin, first, _, courses = setup_school(session)
    core = draft(session, admin, "CORE")
    for members, links in (([first, admin.id], courses), ([first], [uuid4()]), ([first], []), ([], courses)):
        edit = change(core, member_ids=members, enable_courses=links, status="active")
        with pytest.raises(DomainException):
            preview(session, admin, edit)
        session.rollback()
    assert core.status == "draft"
    assert not session.exec(select(CohortMember.id)).all()
    assert not session.exec(select(CohortCourse.id)).all()


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")
@pytest.mark.parametrize("same_operation", [True, False])
def test_concurrent_confirmations_apply_once(pg, same_operation):
    with Session(pg) as session:
        admin, first, _, courses = setup_school(session)
        core = draft(session, admin, "CORE")
        actor = admin.id
        edit = change(core, member_ids=[first], enable_courses=courses, status="active")
        token = preview(session, admin, edit)["review_token"]
    barrier = Barrier(2)
    operation = uuid4()

    def submit(identifier):
        with Session(pg) as session:
            actor_row = session.get(User, actor)
            barrier.wait(timeout=5)
            try:
                return apply_change(session, actor_row, edit, identifier, token)
            except DomainException as error:
                return error.status_code

    with ThreadPoolExecutor(2) as workers:
        requests = [workers.submit(submit, key) for key in (operation, operation if same_operation else uuid4())]
        results = [request.result(timeout=15) for request in requests]
    if same_operation:
        assert isinstance(results[0], dict) and results[0] == results[1]
    else:
        assert results.count(409) == 1 and sum(isinstance(value, dict) for value in results) == 1
    with Session(pg) as session:
        assert session.exec(select(Cohort.revision)).one() == edit.revision + 1
        assert len(session.exec(select(CohortReceipt.id)).all()) == 1
        assert len(session.exec(select(AdminAuditEvent.id)).all()) == 2


def test_restore_archive_to_draft_for_review(session):
    admin, first, _, courses = setup_school(session)
    core = draft(session, admin, "CORE")
    confirm(session, admin, change(core, member_ids=[first], enable_courses=courses, status="active"))
    confirm(session, admin, change(core, status="archived"))
    assert confirm(session, admin, change(core, status="draft"))["gained"] == 0
    assert core.status == "draft"
    assert confirm(session, admin, change(core, status="active"))["gained"] == 3
