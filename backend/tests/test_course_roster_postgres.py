"""Real database coverage for pagination, aggregate placement and overlapping grants."""

import os

import pytest
from sqlmodel import Session

from app.core.config import settings
from app.crud import admin_queries
from app.crud.enrollment import course_roster
from app.models import Course, User, UserRole
from app.schemas.courses import CourseRoster
from test_course_roster import group, learner, membership
from test_sync_postgres import pg  # noqa: F401


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")
def test_migrated_register_pages_and_totals_stay_distinct(pg, monkeypatch):
    monkeypatch.setattr(settings, "COHORT_MODE", "enforce")
    with Session(pg) as session:
        owner = User(email="owner@example.org", full_name="Teacher", role=UserRole.educator, password_hash="disabled")
        students = [learner(f"student{i}", name="طالب") for i in range(101)]
        course = Course(title="Databases", description="", educator_id=owner.id)
        a, b = group("A", course), group("B", course)
        session.add_all([owner, *students, a[0], b[0]])
        session.flush()
        session.add(course)
        session.flush()
        session.add_all([a[1], b[1], *(membership(c[0], s) for c in (a, b) for s in students)])
        session.commit()

        first, last = [CourseRoster.model_validate(course_roster(session, course.id, "طالب", None, n, 100))
                       for n in (0, 100)]
        assert first.revision == last.revision and first.total == last.total == 101
        assert len(first.students) == 100 and len(last.students) == 1
        combined = first.students + last.students
        assert len({s.student_id for s in combined}) == 101
        assert all(s.cohort_ids == [a[0].id, b[0].id] for s in combined)
        assert course_roster(session, course.id, "STUDENT1@", b[0].id, 0, 100)["total"] == 1
        for wildcard in ("%", "_"):
            assert not course_roster(session, course.id, wildcard, None, 0, 100)["total"]
        monkeypatch.setattr(settings, "COHORT_MODE", "prepare")
        stats = admin_queries.get_dashboard_stats(session)
        assert (stats.total_students, stats.placed_students, stats.unplaced_students) == (101, 101, 0)
        directory = admin_queries.get_users_for_admin(session, role=UserRole.student, limit=101)
        assert len(directory) == 101 and all(s.course_count == 1 for s in directory)
        detail = admin_queries.get_user_detail_for_admin(session, combined[0].student_id)
        assert detail.course_count == 1 and len(detail.courses[0].cohorts) == 2
