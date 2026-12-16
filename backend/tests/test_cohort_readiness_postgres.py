"""Exercise a placement change between the count and the approved file check."""
import os

import pytest
from sqlalchemy import text
from sqlmodel import Session

from app.models import CohortMember, Course, User, UserRole
from app.scripts import cohort_readiness
from test_course_roster import group, learner, membership
from test_sync_postgres import pg  # noqa: F401


@pytest.mark.skipif(not os.environ.get("ASALA_TEST_POSTGRES_URL"), reason="Needs isolated PostgreSQL")
def test_approval_uses_one_read_only_snapshot_across_withdrawal(pg, monkeypatch):
    with Session(pg) as setup:
        owner = User(full_name="Owner", role=UserRole.educator, email="owner@example.org", password_hash="disabled")
        student = learner("member")
        course = Course(title="Math", description="", educator_id=owner.id)
        cohort, link = group("A", course)
        member = membership(cohort, student)
        setup.add_all([owner, student, cohort])
        setup.flush()
        setup.add(course)
        setup.flush()
        setup.add_all([member, link])
        approved = {(course.id, student.id)}
        member_id = member.id
        setup.commit()

    original = cohort_readiness.reconcile

    def withdraw_then_compare(reader, expected):
        assert reader.execute(text("SHOW transaction_read_only")).scalar_one() == "on"
        with Session(pg) as writer:
            changed = writer.get(CohortMember, member_id)
            changed.status = "withdrawn"
            writer.commit()
        return original(reader, expected)

    with monkeypatch.context() as patch, Session(pg) as reader:
        patch.setattr(cohort_readiness, "reconcile", withdraw_then_compare)
        report, code = cohort_readiness.run(reader, approved)
        assert code == 0 and report["counts"]["active_pairs"] == 1
        assert report["approval"]["status"] == "match"

    with Session(pg) as reader:
        report, code = cohort_readiness.run(reader, approved)
        assert code == 1 and report["counts"]["active_pairs"] == 0
        assert report["approval"]["missing"] == 1 and report["approval"]["unexpected"] == 0
