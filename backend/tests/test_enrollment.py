"""The query used for access, counts and course sources must agree."""
import pytest
from sqlmodel import col, select

from app.crud.enrollment import active_pairs, course_sources, has_access, student_courses
from app.models import AccountStatus, Cohort, CohortCourse, CohortMember, Course, User, UserRole


@pytest.fixture
def placement(session):
    student = User(full_name="Student", email="student@example.org", role=UserRole.student, password_hash="disabled")
    teacher = User(full_name="Teacher", email="teacher@example.org", role=UserRole.educator, password_hash="disabled")
    core = Cohort(code="Y1", name="Year 1", term="2026", status="active")
    course = Course(title="Database Systems", description="", educator_id=teacher.id)
    member = CohortMember(cohort_id=core.id, student_id=student.id)
    link = CohortCourse(cohort_id=core.id, course_id=course.id)
    session.add_all([student, teacher, core, course, member, link])
    session.flush()
    return dict(student=student, cohort=core, course=course, membership=member, link=link)


def test_overlap_is_one_course_but_keeps_both_sources(session, placement):
    student, core = placement["student"], placement["cohort"]
    shared, member = placement["course"], placement["membership"]
    lab = Cohort(code="LAB", name="Data Lab", term="2026", status="active")
    second = Course(title="Math", description="", educator_id=shared.educator_id)
    peer = User(full_name=student.full_name, email="peer@example.org", role=UserRole.student, password_hash="disabled")
    session.add_all([
        lab, second, peer,
        CohortCourse(cohort_id=lab.id, course_id=shared.id),
        CohortCourse(cohort_id=core.id, course_id=second.id),
        CohortMember(cohort_id=lab.id, student_id=student.id),
        CohortMember(cohort_id=lab.id, student_id=peer.id),
    ])
    pairs = session.exec(active_pairs()).all()
    assert len(pairs) == 3
    assert set(pairs) == {(student.id, shared.id), (student.id, second.id), (peer.id, shared.id)}
    assert set(session.exec(student_courses(student.id))) == {shared.id, second.id}
    assert session.exec(select(Course.id).where(col(Course.id).in_(student_courses(peer.id)))).all() == [shared.id]
    assert not has_access(session, peer.id, second.id)
    lab_info = {"id": str(lab.id), "name": lab.name}
    core_info = {"id": str(core.id), "name": core.name}
    assert course_sources(session, student.id) == {shared.id: [lab_info, core_info], second.id: [core_info]}
    member.status = "withdrawn"
    assert has_access(session, student.id, shared.id)
    assert course_sources(session, student.id) == {shared.id: [lab_info]}
    lab.status = "archived"
    assert not has_access(session, student.id, shared.id)
    assert course_sources(session, student.id) == {}


@pytest.mark.parametrize("record, field, value", [
    ("student", "role", UserRole.educator),
    ("student", "status", AccountStatus.suspended),
    ("cohort", "status", "draft"),
    ("cohort", "status", "archived"),
    ("course", "is_deleted", True),
    ("membership", "status", "suspended"),
    ("membership", "status", "withdrawn"),
    ("membership", "status", "completed"),
    ("link", "enabled", False),
])
def test_ineligible_placement_excluded_everywhere(session, placement, record, field, value):
    student, course = placement["student"], placement["course"]
    assert has_access(session, student.id, course.id)
    setattr(placement[record], field, value)
    assert not has_access(session, student.id, course.id)
    assert session.exec(active_pairs()).all() == []
    assert session.exec(student_courses(student.id)).all() == []
    assert course_sources(session, student.id) == {}
