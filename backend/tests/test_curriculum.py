"""Exercise the same curriculum identities through REST and offline authoring."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import event

from app.models import Assignment, Course, Module, Submission
from test_sync_integrity import answer, author, post, tx


def test_assignment_edits_update_both_views_and_course_versions(client, session, educator_token_headers):
    auth = educator_token_headers
    cid, aid = author(client, auth)
    base = f"/courses/{cid}"
    assignment = f"{base}/assignments/{aid}"
    module = f"{base}/modules/{aid}"
    updated = client.put(assignment, headers=auth, json={
        "title": "Revised", "description": "Write two pages", "due_date": "2026-12-24T18:00:00+02:00"
    })
    assert updated.status_code == 200
    visible = client.get(module, headers=auth).json()
    assert visible["title"] == "Revised"
    assert visible["content"] == visible["assignment_schema"]["instructions"] == "Write two pages"
    assert visible["due_date"] == updated.json()["due_date"] == "2026-12-24T16:00:00"
    changed = tx("assignment", aid, "UPDATE_ASSIGNMENT", title="Final", courseId=str(cid),
                 assignmentSchema={"instructions": "Final instructions", "submissionMethod": "file_upload"})
    update = tx("course", cid, "UPDATE_COURSE", title="Revised course")
    assert all(r["status"] == "accepted" for r in post(client, auth, changed, update))
    assert session.get(Course, cid).version == 2
    assert client.get(assignment, headers=auth).json()["description"] == "Final instructions"
    assert client.get(module, headers=auth).json()["assignment_schema"]["submission_method"] == "file_upload"
    assert client.put(base, headers=auth, json={"title": "Last revision"}).status_code == 200
    assert session.get(Course, cid).version == 3


@pytest.mark.parametrize("path", ["assignments", "modules"])
def test_unused_mirrors_are_deleted_together(client, session, educator_token_headers, path):
    cid, aid = author(client, educator_token_headers)
    result = client.delete(f"/courses/{cid}/{path}/{aid}", headers=educator_token_headers)
    assert result.status_code == 204
    assert session.get(Module, aid) is None
    assert session.get(Assignment, aid) is None


def test_existing_submissions_block_both_deletes_and_conversion(
    client, session, educator_token_headers, student_token_headers
):
    auth = educator_token_headers
    cid, aid = author(client, auth)
    sid = uuid4()
    assert post(client, student_token_headers, answer(aid, sid))[0]["status"] == "accepted"
    for kind in ("assignments", "modules"):
        assert client.delete(f"/courses/{cid}/{kind}/{aid}", headers=auth).status_code == 409
    path = f"/courses/{cid}/modules/{aid}"
    assert client.put(path, headers=auth, json={"content_type": "reading"}).status_code == 409
    change = tx("module", aid, "UPDATE_MODULE", title="Reading", type="reading", courseId=str(cid))
    assert post(client, auth, change)[0]["status"] == "rejected"
    assert client.get(path, headers=auth).json()["content_type"] == "assignment"
    assert session.get(Assignment, aid) and session.get(Submission, sid).content == "Answer A"


def test_standalone_assignments_do_not_become_modules(client, session, educator_token_headers):
    auth = educator_token_headers
    cid, _ = author(client, auth)
    url = f"/courses/{cid}/assignments"
    created = client.post(url, headers=auth, json={"title": "Standalone", "due_date": "2027-01-01T00:00:00Z"})
    aid = UUID(created.json()["id"])
    assert client.put(f"{url}/{aid}", headers=auth, json={"title": "Updated"}).status_code == 200
    collision = tx("module", aid, "CREATE_MODULE", title="Reading", courseId=str(cid))
    assert post(client, auth, collision)[0]["status"] == "rejected"
    assert not session.get(Module, aid)
    assert session.get(Assignment, aid).title == "Updated"
    assert client.delete(f"{url}/{aid}", headers=auth).status_code == 204


@pytest.mark.parametrize("flag", ["isGradedAssignment", "is_graded_assignment"])
def test_quiz_flags_survive_rest_and_ungrading_removes_target(client, session, educator_token_headers, flag):
    auth = educator_token_headers
    cid, _ = author(client, auth)
    url = f"/courses/{cid}/modules"
    quiz = {
        "content_type": "quiz", "title": "Exam", "order_index": 3,
        "quiz_schema": {
            flag: True, "questions": [{"id": "1", "prompt": "Question", "options": [
                {"id": "A", "text": "Answer", "isCorrect": True}
            ]}]
        }
    }
    result = client.post(url, headers=auth, json=quiz)
    assert result.status_code == 201
    module = result.json()
    assert module["quiz_schema"]["questions"][0]["options"][0]["is_correct"]
    aid = UUID(module["id"])
    assert session.get(Assignment, aid).title == "Exam"
    assert client.put(f"{url}/{aid}", headers=auth, json={"content_type": "reading"}).status_code == 200
    assert session.get(Assignment, aid) is None
    assert session.get(Module, aid).quiz_schema is None


def test_deleted_parent_blocks_item_lookups_and_writes(client, educator_token_headers):
    auth = educator_token_headers
    cid, aid = author(client, auth)
    assert client.delete(f"/courses/{cid}", headers=auth).status_code == 204
    for kind in ("assignments", "modules"):
        url = f"/courses/{cid}/{kind}/{aid}"
        assert client.get(url, headers=auth).status_code == 404
        assert client.put(url, headers=auth, json={"title": "Updated"}).status_code == 404
        assert client.delete(url, headers=auth).status_code == 404


def test_syllabus_uses_a_bounded_projection(client, session, educator_token_headers):
    auth = educator_token_headers
    cid, _ = author(client, auth)
    mid = uuid4()
    assert post(client, auth, tx("module", mid, "CREATE_MODULE", title="Second", courseId=str(cid),
                                 type="reading", sequenceOrder=2))[0]["status"] == "accepted"
    path = f"/courses/{cid}/modules"
    queries = []

    def capture(conn, cursor, statement, *args):
        if "FROM module" in statement:
            queries.append(statement)

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        page = client.get(f"{path}?skip=1&limit=1", headers=auth)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert [item["id"] for item in page.json()] == [str(mid)]
    assert len(queries) == 1
    assert all(field not in queries[0] for field in ("module.content,", "quiz_schema", "media_variants"))
    assert client.get(f"{path}?skip=-1", headers=auth).status_code == 422
    assert client.get(f"{path}?limit=101", headers=auth).status_code == 422
