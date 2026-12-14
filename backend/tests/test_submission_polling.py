"""Scoped metadata and body reads for grade polls."""

from uuid import uuid4

from sqlalchemy import event

from app.models import Assignment, Course, Submission, SyncStatus, UserRole
from test_sync_integrity import additional_user, answer, author, post


PATH = "/assignments/my-submissions"
METADATA = PATH + "/metadata"
BATCH = PATH + "/batch"


def test_polling_scopes_match_full_read(client, session, student_token_headers,
                                        educator_token_headers, admin_token_headers):
    student, educator = student_token_headers, educator_token_headers
    other = additional_user(session, UserRole.student)
    outsider = additional_user(session, UserRole.educator)
    course_id, aid = author(client, educator)
    mine, theirs = uuid4(), uuid4()
    post(client, student, answer(aid, mine))
    post(client, other, answer(aid, theirs, "Answer B"))
    ids = {"ids": [str(mine), str(theirs), str(uuid4())]}

    for path, params in [(METADATA, {}), (BATCH, ids)]:
        assert client.get(path, params=params).status_code == 401
        assert client.get(path, headers=admin_token_headers, params=params).status_code == 403
        wrong_actor = {**student, "X-Asala-Actor": str(uuid4())}
        assert client.get(path, headers=wrong_actor, params=params).status_code == 403
        for actor, visible in [(student, [mine]), (other, [theirs]), (outsider, []),
                               (educator, sorted([mine, theirs]))]:
            response = client.get(path, headers=actor, params=params)
            assert response.status_code == 200
            assert "no-store" in response.headers["cache-control"]
            assert [row["id"] for row in response.json()] == list(map(str, visible))
            if path == BATCH:
                assert response.json() == client.get(PATH, headers=actor).json()

    assert client.get(BATCH, headers=student).status_code == 422
    assert client.get(BATCH, headers=student, params={"ids": [str(mine)] * 11}).status_code == 422
    assert client.get(METADATA, headers=student, params={"skip": -1}).status_code == 422
    assert client.get(BATCH, headers=educator, params={"ids": [str(mine)]}).json()[0]["id"] == str(mine)

    # An ID seen during a previous poll confers no subsequent read permission.
    session.get(Submission, theirs).is_deleted = True
    session.commit()
    for path in [PATH, METADATA, BATCH]:
        assert [row["id"] for row in client.get(path, headers=educator, params=ids).json()] == [str(mine)]
    session.get(Course, course_id).is_deleted = True
    session.commit()
    for path in [PATH, METADATA, BATCH]:
        assert client.get(path, headers=educator, params=ids).json() == []
        assert client.get(path, headers=student, params=ids).json() == []


def test_metadata_is_a_projection_and_tracks_feedback(client, session, student_token_headers, educator_token_headers):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    post(client, student_token_headers, answer(aid, sid))
    statements = []

    def capture(conn, cursor, statement, *args):
        if "FROM submission" in statement:
            statements.append(statement)

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        before = client.get(METADATA, headers=student_token_headers).json()[0]
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert len(statements) == 1
    for field in ("attachments", "content", "feedback", "conflict_payload", "password_hash"):
        assert field not in statements[0]
    assert set(before) == {"id", "version", "updated_at", "sync_status", "student_name", "assignment_title"}

    for note in ("First", "Updated"):
        graded = client.put(f"/assignments/{aid}/submissions/{sid}/grade", headers=educator_token_headers,
                            json={"version": before["version"], "grade": 0, "feedback": note})
        assert graded.status_code == 200
        after = client.get(METADATA, headers=student_token_headers).json()[0]
        assert after["updated_at"] != before["updated_at"]
        detail = client.get(BATCH, headers=student_token_headers, params={"ids": str(sid)}).json()[0]
        assert {key: detail[key] for key in after} == after
        assert detail["feedback"] == note and detail["grade"] == 0
        before = after


def test_metadata_pages_are_bounded_and_ordered(client, session, test_educator, test_student, student_token_headers):
    course = Course(educator_id=test_educator.id, title="Course", description="")
    session.add(course)
    ids = []
    for i in range(201):
        work = Assignment(course_id=course.id, title=str(i), description="")
        sub = Submission(assignment_id=work.id, student_id=test_student.id,
                         content="Body", sync_status=SyncStatus.synced)
        session.add_all([work, sub])
        ids.append(str(sub.id))
    session.commit()
    first = client.get(METADATA, headers=student_token_headers).json()
    last = client.get(METADATA, headers=student_token_headers, params={"skip": len(first)}).json()
    assert len(first) == 200
    assert [row["id"] for row in first + last] == sorted(ids)
