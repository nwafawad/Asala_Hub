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


def test_sparse_graded_quiz_patches_keep_questions_and_mirror(client, session, educator_token_headers):
    auth = educator_token_headers
    cid, _ = author(client, auth)
    path = f"/courses/{cid}/modules"
    response = client.post(path, headers=auth, json={
        "title": "Exam", "content_type": "quiz", "order_index": 2,
        "quiz_schema": {"isGradedAssignment": True, "allowRetries": False, "passingScorePercentage": 0,
                        "questions": [{"id": "1", "prompt": "What?"}]},
        "assignment_schema": {"instructions": "Attempt all", "rubricCriteria": [{"points": 5}]},
    })
    assert response.status_code == 201
    mid = UUID(response.json()["id"])
    result = client.put(f"{path}/{mid}", headers=auth, json={
        "quiz_schema": {"time_limit_minutes": 20},
        "assignment_schema": {"maxFileSizeMb": 5},
    })
    assert result.status_code == 200
    mod = result.json()
    assert mod["quiz_schema"] == {**response.json()["quiz_schema"], "time_limit_minutes": 20}
    assert mod["assignment_schema"] == {**response.json()["assignment_schema"], "max_file_size_mb": 5}
    assert session.get(Assignment, mid).description == "Attempt all"
    assert client.put(f"{path}/{mid}", headers=auth, json={"quiz_schema": None}).status_code == 409
    patch = tx("assignment", mid, "UPDATE_ASSIGNMENT", courseId=str(cid), quizSchema={"timeLimitMinutes": 10})
    assert post(client, auth, patch)[0]["status"] == "accepted"
    assert session.get(Module, mid).quiz_schema == {**mod["quiz_schema"], "time_limit_minutes": 10}
    assert client.put(f"{path}/{mid}", headers=auth, json={
        "quiz_schema": {"isGradedAssignment": False}
    }).status_code == 200
    assert not session.get(Assignment, mid)


def test_title_preserves_legacy_instructions(client, session, educator_token_headers):
    auth = educator_token_headers
    cid, aid = author(client, auth)
    mod, task = session.get(Module, aid), session.get(Assignment, aid)
    mod.content = task.description = ""
    mod.assignment_schema = {"instructions": "Write an essay."}
    session.commit()
    response = client.put(f"/courses/{cid}/assignments/{aid}", headers=auth, json={"title": "Renamed"})
    assert response.status_code == 200
    assert session.get(Module, aid).assignment_schema["instructions"] == "Write an essay."


def test_offline_work_after_removal_is_terminal(client, session, educator_token_headers, student_token_headers):
    auth = educator_token_headers
    cid, aid = author(client, auth)
    assert client.delete(f"/courses/{cid}/assignments/{aid}", headers=auth).status_code == 204
    for action in ("UPDATE_ASSIGNMENT", "CREATE_ASSIGNMENT"):
        stale = tx("assignment", aid, action, title="Old", type="assignment", courseId=str(cid))
        result = post(client, auth, {**stale, "schema_version": 3})[0]
        assert result["code"] == "deleted_parent" and not result["retryable"]
    assert not session.get(Assignment, aid) and not session.get(Module, aid)
    response = post(client, student_token_headers, answer(aid, uuid4()))[0]
    assert response["code"] == "deleted_parent" and not response["retryable"]
    arriving = uuid4()
    update = tx("module", arriving, "UPDATE_MODULE", title="Later", courseId=str(cid))
    assert post(client, auth, update)[0]["retryable"]
    assert not session.get(Module, arriving)
    create = tx("module", arriving, "CREATE_MODULE", title="First", courseId=str(cid))
    assert all(r["status"] == "accepted" for r in post(client, auth, create, update))


def test_regraded_target_requires_current_generation_despite_clock_skew(
    client, educator_token_headers, student_token_headers,
):
    educator = educator_token_headers
    cid, aid = author(client, educator)
    path = f"/courses/{cid}/modules/{aid}"
    assert client.put(path, headers=educator, json={"content_type": "reading"}).status_code == 200
    restored = client.put(path, headers=educator, json={
        "title": "Algebra", "content_type": "quiz",
        "quiz_schema": {"isGradedAssignment": True, "questions": []},
    }).json()
    assert restored["assessment_generation"] == 1
    old = answer(aid, uuid4(), "Old essay", version=0)
    old.update(schema_version=3, client_timestamp="2099-02-10T12:00:00Z")
    refused = post(client, student_token_headers, old)[0]
    assert refused["code"] == "stale_assessment" and not refused["retryable"]
    current = answer(aid, uuid4(), "42", version=0, assessment_generation=1)
    current.update(schema_version=4, client_timestamp="2001-10-10T00:01:00Z")
    accepted = post(client, student_token_headers, current)[0]
    assert accepted["status"] == "accepted"
    assert post(client, student_token_headers, current)[0] == accepted
    row, = client.get("/assignments/my-submissions", headers=student_token_headers).json()
    assert row["content"] == "42" and row["assessment_generation"] == 1


def test_quiz_conversion_keeps_explicit_grade_flag(client, educator_token_headers):
    cid, aid = author(client, educator_token_headers)
    quiz = client.put(f"/courses/{cid}/modules/{aid}", headers=educator_token_headers,
                      json={"content_type": "quiz", "quiz_schema": {"questions": []}})
    assert quiz.status_code == 200 and quiz.json()["quiz_schema"]["is_graded_assignment"] is True


def test_deleted_module_activity_is_terminal_but_unknown_modules_retry(
    client, educator_token_headers, student_token_headers,
):
    cid, aid = author(client, educator_token_headers)
    assert client.delete(f"/courses/{cid}/modules/{aid}", headers=educator_token_headers).status_code == 204
    completed = tx("module_progress", aid, "COMPLETE_MODULE", isCompleted=True)
    attempt = tx("quiz_attempt", aid, "SUBMIT_ASSIGNMENT", scorePercentage=80)
    waiting = tx("module_progress", uuid4(), "COMPLETE_MODULE", isCompleted=True)
    results = post(client, student_token_headers, completed, attempt, waiting)
    # Batches return processing order. Match by transaction ID across targets.
    assert {r["transaction_id"]: (r["code"], r["retryable"]) for r in results} == {
        completed["transaction_id"]: ("deleted_parent", False),
        attempt["transaction_id"]: ("deleted_parent", False),
        waiting["transaction_id"]: ("missing_parent", True),
    }


def test_v4_assignment_translation_requires_explicit_clear(client, educator_token_headers, session):
    cid, aid = author(client, educator_token_headers)

    def edit(**schema):
        change = tx("assignment", aid, "UPDATE_ASSIGNMENT", courseId=str(cid), type="assignment",
                    title="Essay", content="Write", sequenceOrder=1,
                    assignmentSchema={"instructions": "Write", **schema})
        assert post(client, educator_token_headers, {**change, "schema_version": 4})[0]["status"] == "accepted"
        return session.get(Module, aid).assignment_schema.get("instructions_ar")

    assert edit(instructionsAr="اكتب") == "اكتب"
    assert edit() == "اكتب"
    assert edit(instructionsAr=None) is None
