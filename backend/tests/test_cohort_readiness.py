"""Pilot readiness reads aggregate counts and never echoes approved roster content."""
import json
from uuid import uuid4

import pytest

from app.models import (
    AccountStatus, Assignment, Cohort, CohortCourse, CohortMember, Course, Submission, SyncStatus, User, UserRole,
)
from app.scripts import cohort_readiness
from app.scripts.cohort_readiness import ApprovalError, load_approved, readiness, run


def _student(session, name, status=AccountStatus.active):
    user = User(full_name=name, email=f"{name.lower()}@example.org", role=UserRole.student,
                status=status, password_hash="-")
    session.add(user)
    return user


@pytest.fixture
def pilot(session, test_student, test_educator):
    """Two placed learners, one overlap, one unplaced learner with work and a suspended member."""
    second, unplaced = _student(session, "Second"), _student(session, "Unplaced")
    suspended = _student(session, "Suspended", AccountStatus.suspended)
    c1, c2, c3, c4 = (Course(educator_id=test_educator.id, title=f"C{n}", description="") for n in range(1, 5))
    retired = Course(educator_id=test_educator.id, title="Retired", description="", is_deleted=True)
    core = Cohort(code="CORE", name="Core", term="T1", status="active")
    elective = Cohort(code="ELEC", name="Elective", term="T1", status="active")
    draft = Cohort(code="DRAFT", name="Draft", term="T1", status="draft")
    session.add_all([c1, c2, c3, c4, retired, core, elective, draft])
    session.flush()
    session.add_all([
        CohortCourse(cohort_id=core.id, course_id=c1.id), CohortCourse(cohort_id=core.id, course_id=c2.id),
        CohortCourse(cohort_id=core.id, course_id=retired.id), CohortCourse(cohort_id=elective.id, course_id=c1.id),
        CohortCourse(cohort_id=draft.id, course_id=c3.id),
        CohortMember(cohort_id=core.id, student_id=test_student.id),
        CohortMember(cohort_id=core.id, student_id=second.id),
        CohortMember(cohort_id=core.id, student_id=suspended.id),
        CohortMember(cohort_id=elective.id, student_id=test_student.id),
        CohortMember(cohort_id=draft.id, student_id=unplaced.id),
    ])
    tasks = {course.id: Assignment(course_id=course.id, title="Task", description="") for course in (c1, c2)}
    session.add_all(tasks.values())
    session.flush()
    for learner, course in [(test_student, c1), (unplaced, c1), (suspended, c2)]:
        session.add(Submission(assignment_id=tasks[course.id].id, student_id=learner.id, content="Private",
                               sync_status=SyncStatus.synced))
    session.commit()
    pairs = {(c.id, s.id) for c in (c1, c2) for s in (test_student, second)}
    return dict(pairs=pairs, unplaced=unplaced, c4=c4)


def test_empty_database_counts_zero_without_flushing(session):
    pending = _student(session, "Pending")
    assert set(readiness(session).values()) == {0}
    assert pending in session.new


def test_counts_follow_grant_and_overview_definitions(session, pilot):
    assert readiness(session) == {
        "active_students": 3, "placed_students": 2, "unplaced_students": 1,
        "nondeleted_courses": 4, "unlinked_courses": 2,
        "grant_paths": 5, "active_pairs": 4, "overlapping_pairs": 1,
        "pending_submissions": 0, "unresolved_conflicts": 0,
        "ungranted_work_pairs": 2, "ungranted_work_students": 2,
    }
    assert not session.dirty and not session.new


def test_server_work_counts_exclude_deleted_and_resolved(session, pilot):
    from sqlmodel import select

    one, two, three = session.exec(select(Submission)).all()
    one.sync_status = SyncStatus.pending
    two.sync_status = three.sync_status = SyncStatus.conflict
    two.resolution_status = "resolved"
    session.commit()
    report = readiness(session)
    assert report["pending_submissions"] == report["unresolved_conflicts"] == 1
    one.is_deleted = three.is_deleted = True
    session.commit()
    report = readiness(session)
    assert report["pending_submissions"] == report["unresolved_conflicts"] == 0


def test_exact_approval_matches(session, pilot):
    report, code = run(session, set(pilot["pairs"]))
    assert code == 0
    assert report["approval"] == {"status": "match", "invalid_course_ids": 0, "invalid_student_ids": 0,
                                  "approved_pairs": 4, "missing": 0, "unexpected": 0}


def test_mismatch_reports_counts_without_identifiers(session, pilot):
    approved = set(pilot["pairs"])
    approved.pop()
    approved.add((pilot["c4"].id, pilot["unplaced"].id))
    report, code = run(session, approved)
    assert code == 1
    assert report["approval"] == {"status": "mismatch", "invalid_course_ids": 0, "invalid_student_ids": 0,
                                  "approved_pairs": 4, "missing": 1, "unexpected": 1}
    text = json.dumps(report)
    assert str(pilot["c4"].id) not in text and str(pilot["unplaced"].id) not in text


def _csv(tmp_path, body):
    path = tmp_path / "approved.csv"
    path.write_text(body, encoding="utf-8")
    return str(path)


def test_load_approved_accepts_header_bom_and_blank_lines(tmp_path):
    course, student = uuid4(), uuid4()
    path = tmp_path / "approved.csv"
    path.write_text(f"﻿course_id,student_id\r\n{course},{student}\r\n\r\n", encoding="utf-8")
    assert load_approved(str(path)) == {(course, student)}


@pytest.mark.parametrize("body, error, line", [
    ("", "invalid_header", 1),
    ("student_id,course_id\n", "invalid_header", 1),
    ("course_id,student_id\n", "empty", None),
    ("course_id,student_id\nnot-a-uuid,{s}\n", "invalid_uuid", 2),
    ("course_id,student_id\n{c},{s},extra\n", "invalid_row", 2),
    ("course_id,student_id\n{c},{s}\n{c},{s}\n", "duplicate_pair", 3),
])
def test_load_approved_rejects_unusable_files(tmp_path, body, error, line):
    path = _csv(tmp_path, body.format(c=uuid4(), s=uuid4()))
    with pytest.raises(ApprovalError) as raised:
        load_approved(path)
    assert (raised.value.code, raised.value.line) == (error, line)


def test_load_approved_reports_missing_file_generically(tmp_path):
    with pytest.raises(ApprovalError) as raised:
        load_approved(str(tmp_path / "Private Name.csv"))
    assert raised.value.code == "unreadable" and "Private" not in str(raised.value)


def test_cli_rejects_invalid_approval_before_database_and_hides_content(tmp_path, capsys, monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("database opened")

    monkeypatch.setattr(cohort_readiness, "run", forbidden)
    secret = "Amina Private"
    code = cohort_readiness.main(["--approved", _csv(tmp_path, f"course_id,student_id\n{secret},{uuid4()}\n")])
    out = capsys.readouterr()
    assert code == 2
    assert json.loads(out.out) == {"approval": {"status": "invalid", "error": "invalid_uuid", "line": 2}}
    assert secret not in out.out + out.err and "approved.csv" not in out.out + out.err


def test_cli_hides_database_failures(tmp_path, capsys, monkeypatch):
    def failing(*_args, **_kwargs):
        raise RuntimeError("password=hunter2 host=private")

    monkeypatch.setattr(cohort_readiness, "run", failing)
    code = cohort_readiness.main([])
    out = capsys.readouterr()
    assert code == 3
    assert json.loads(out.out) == {"error": "database_unavailable"}
    assert "hunter2" not in out.out + out.err


def test_invalid_approved_ids_are_counted_once(session, pilot, test_educator):
    retired = uuid4()
    unknown = uuid4()
    approved = pilot["pairs"] | {(retired, unknown), (retired, test_educator.id)}
    report, code = run(session, approved)
    assert code == 1
    assert report["approval"]["missing"] == 2
    assert report["approval"]["invalid_course_ids"] == 1
    assert report["approval"]["invalid_student_ids"] == 2
    assert str(unknown) not in json.dumps(report)


def test_cli_emits_only_one_report_with_app_sql_tracing(tmp_path, monkeypatch, capsys):
    from sqlmodel import SQLModel, create_engine
    from app.core.config import settings

    url = f"sqlite:///{tmp_path / 'rehearsal.sqlite'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    engine.dispose()
    monkeypatch.setattr(settings, "DATABASE_URL", url)
    monkeypatch.setattr(settings, "ECHO_SQL", True)
    assert cohort_readiness.main([]) == 0
    output = capsys.readouterr().out
    assert len(output.splitlines()) == 1
    assert json.loads(output)["counts"]["active_pairs"] == 0
