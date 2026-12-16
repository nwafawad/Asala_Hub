"""Read-only cohort pilot readiness counts and approved roster reconciliation.

Run from backend with python -m app.scripts.cohort_readiness [--approved FILE].
The output holds aggregate counts only. It never prints names, identifiers,
file contents or connection settings. Exit codes are 0 success, 1 approved
roster mismatch, 2 unusable approval file and 3 configuration or database
failure. See docs/cohort-pilot.md.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from uuid import UUID

from sqlalchemy import and_, text
from sqlmodel import Session, col, create_engine, func, select

from app.crud.enrollment import _grants, _linked_cohorts, active_pairs
from app.models import AccountStatus, Assignment, CohortCourse, CohortMember, Course, Submission, SyncStatus, User, UserRole

HEADER = ["course_id", "student_id"]


class ApprovalError(Exception):
    """Carries a stable code and an optional line number, never file content."""

    def __init__(self, code: str, line: int | None = None):
        super().__init__(code)
        self.code = code
        self.line = line


def load_approved(path: str) -> set[tuple[UUID, UUID]]:
    """Parse the institution's approved (course_id, student_id) pairs."""
    pairs: set[tuple[UUID, UUID]] = set()
    try:
        with open(path, newline="", encoding="utf-8-sig") as handle:
            reader = csv.reader(handle, strict=True)
            header = next(reader, None)
            if header is None or [cell.strip().lower() for cell in header] != HEADER:
                raise ApprovalError("invalid_header", 1)
            for row in reader:
                line = reader.line_num
                if not row or all(not cell.strip() for cell in row):
                    continue
                if len(row) != 2:
                    raise ApprovalError("invalid_row", line)
                try:
                    pair = (UUID(row[0].strip()), UUID(row[1].strip()))
                except ValueError:
                    raise ApprovalError("invalid_uuid", line) from None
                if pair in pairs:
                    raise ApprovalError("duplicate_pair", line)
                pairs.add(pair)
    except ApprovalError:
        raise
    except UnicodeDecodeError:
        raise ApprovalError("invalid_encoding") from None
    except csv.Error:
        raise ApprovalError("invalid_csv") from None
    except OSError:
        raise ApprovalError("unreadable") from None
    if not pairs:
        raise ApprovalError("empty")
    return pairs


def begin_snapshot(session: Session) -> None:
    """On PostgreSQL every later query reads one consistent, read-only snapshot.

    Call first in a fresh transaction. SQLite reads through a single connection.
    """
    if session.get_bind().dialect.name == "postgresql":
        session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))


def readiness(session: Session) -> dict[str, int]:
    """Aggregate counts using the same grant and admin overview definitions."""
    pairs = active_pairs().subquery()
    paths = _grants(CohortMember.student_id, CohortCourse.course_id).subquery()
    overlaps = (
        select(paths.c.student_id, paths.c.course_id)
        .group_by(paths.c.student_id, paths.c.course_id)
        .having(func.count() > 1)
        .subquery()
    )
    work = (
        select(Submission.student_id, Assignment.course_id)
        .join(Assignment, Assignment.id == Submission.assignment_id)
        .join(Course, Course.id == Assignment.course_id)
        .where(col(Submission.is_deleted).is_(False), col(Course.is_deleted).is_(False))
        .distinct()
        .subquery()
    )
    ungranted = (
        select(work.c.student_id, work.c.course_id)
        .select_from(work.outerjoin(pairs, and_(
            pairs.c.student_id == work.c.student_id, pairs.c.course_id == work.c.course_id,
        )))
        .where(pairs.c.student_id.is_(None))
        .subquery()
    )
    counts = {
        "active_students": select(func.count(User.id)).where(
            User.role == UserRole.student, User.status == AccountStatus.active,
        ),
        "placed_students": select(func.count(func.distinct(pairs.c.student_id))),
        "nondeleted_courses": select(func.count(Course.id)).where(col(Course.is_deleted).is_(False)),
        "unlinked_courses": select(func.count(Course.id)).where(
            col(Course.is_deleted).is_(False),
            col(Course.id).not_in(_linked_cohorts(CohortCourse.course_id)),
        ),
        "grant_paths": select(func.count()).select_from(paths),
        "active_pairs": select(func.count()).select_from(pairs),
        "overlapping_pairs": select(func.count()).select_from(overlaps),
        "pending_submissions": select(func.count(Submission.id)).where(
            col(Submission.is_deleted).is_(False), Submission.sync_status == SyncStatus.pending,
        ),
        "unresolved_conflicts": select(func.count(Submission.id)).where(
            col(Submission.is_deleted).is_(False), Submission.sync_status == SyncStatus.conflict,
            col(Submission.resolution_status).is_distinct_from("resolved"),
        ),
        "ungranted_work_pairs": select(func.count()).select_from(ungranted),
        "ungranted_work_students": select(func.count(func.distinct(ungranted.c.student_id))),
    }
    with session.no_autoflush:
        row = session.exec(select(*(query.scalar_subquery() for query in counts.values()))).one()
    result = dict(zip(counts, (int(value or 0) for value in row), strict=True))
    # Admin overview population: active students with no granted course.
    result["unplaced_students"] = result["active_students"] - result["placed_students"]
    return result


def reconcile(session: Session, approved: set[tuple[UUID, UUID]]) -> dict[str, int | str]:
    """Compare the approved set with every current distinct (course, student) pair."""
    current: set[tuple[UUID, UUID]] = set()
    with session.no_autoflush:
        for student_id, course_id in session.exec(active_pairs()).yield_per(2048):
            current.add((course_id, student_id))
    missing_pairs = approved - current
    missing = len(missing_pairs)
    unexpected = len(current - approved)
    invalid_courses = {cid for cid, _ in missing_pairs}
    invalid_students = {sid for _, sid in missing_pairs}
    # Diagnose a typo separately from a valid learner who needs placement.
    # Query in batches so an institution CSV cannot exceed SQLite's bind limit.
    with session.no_autoflush:
        for ids, column, eligible in (
            (invalid_courses, Course.id, col(Course.is_deleted).is_(False)),
            (invalid_students, User.id, User.role == UserRole.student),
        ):
            candidates = list(ids)
            for start in range(0, len(candidates), 500):
                existing = select(column).where(eligible, col(column).in_(candidates[start:start + 500]))
                ids.difference_update(session.exec(existing))
    return {
        "invalid_course_ids": len(invalid_courses), "invalid_student_ids": len(invalid_students),
        "status": "match" if not missing and not unexpected else "mismatch",
        "approved_pairs": len(approved), "missing": missing, "unexpected": unexpected,
    }


def run(session: Session, approved: set[tuple[UUID, UUID]] | None) -> tuple[dict, int]:
    """Read everything inside one transaction. The caller discards it afterwards."""
    begin_snapshot(session)
    report: dict = {"counts": readiness(session)}
    code = 0
    if approved is not None:
        report["approval"] = reconcile(session, approved)
        code = 0 if report["approval"]["status"] == "match" else 1
    return report, code


def _emit(report: dict) -> None:
    print(json.dumps(report, sort_keys=True))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.scripts.cohort_readiness", description=__doc__.splitlines()[0])
    parser.add_argument("--approved", metavar="FILE", help="CSV with header course_id,student_id")
    args = parser.parse_args(argv)

    approved = None
    if args.approved is not None:
        try:
            approved = load_approved(args.approved)
        except ApprovalError as error:
            detail = {"status": "invalid", "error": error.code}
            if error.line is not None:
                detail["line"] = error.line
            _emit({"approval": detail})
            return 2

    try:
        from app.core.config import settings
        # A dedicated engine keeps SQL traces and bound values out of the JSON
        # even when the application normally runs with ECHO_SQL enabled.
        engine = create_engine(settings.normalized_database_url, echo=False, hide_parameters=True)
    except Exception:  # Settings errors can include connection strings.
        _emit({"error": "configuration_invalid"})
        return 3

    try:
        with Session(engine) as session:
            report, code = run(session, approved)
            session.rollback()
    except Exception:  # Database messages can include parameters or hosts.
        _emit({"error": "database_unavailable"})
        return 3
    finally:
        engine.dispose()
    report["cohort_mode"] = settings.COHORT_MODE
    report["campus_relay_configured"] = bool(settings.CAMPUS_MODE or settings.CAMPUS_SERVICE_ACCOUNT_TOKEN)
    _emit(report)
    return code


if __name__ == "__main__":
    sys.exit(main())
