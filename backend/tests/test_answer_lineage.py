"""Answer lineage: stale deletes, grade status, reviewer replacements and corrections after a merge."""

from uuid import uuid4

import pytest

from app.services.submission_service import merge_correction
from test_submission_revisions import v3
from test_sync_integrity import author, post, tx

MINE = "/assignments/my-submissions"


def delete(sid, version=None):
    payload = {} if version is None else {"version": version}
    return {**tx("submission", sid, "DELETE", **payload), "schema_version": 3}


def grade(sid, version, **fields):
    return {**tx("submission", sid, "GRADE_ASSIGNMENT", version=version, **fields), "schema_version": 3}


def only(client, who):
    rows = client.get(MINE, headers=who).json()
    assert len(rows) == 1
    return rows[0]


def test_stale_delete_is_rejected_and_a_reviewed_delete_can_be_restored(
    client, session, educator_token_headers, student_token_headers
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    assert post(client, student, v3(aid, sid, "base"))[0]["status"] == "accepted"
    assert post(client, student, v3(aid, sid, "more recent", 1))[0]["submission_version"] == 2

    stale = post(client, student, delete(sid, 1))[0]
    assert (stale["status"], stale["code"], stale["retryable"]) == ("rejected", "stale_delete", False)
    assert post(client, student, delete(sid))[0]["code"] == "invalid_version"
    assert only(client, teacher)["content"] == "more recent"

    done = post(client, student, delete(sid, 2))[0]
    assert (done["status"], done["submission_version"]) == ("accepted", 3)
    assert client.get(MINE, headers=teacher).json() == []
    # Only the deleted row's own ID can bring the work back.
    assert post(client, student, v3(aid, uuid4(), "elsewhere"))[0]["code"] == "identity"
    assert post(client, student, v3(aid, sid, "unreviewed", 1))[0]["code"] == "invalid_version"
    assert post(client, student, v3(aid, sid, "old offline create", 0))[0]["code"] == "invalid_version"
    back = post(client, student, v3(aid, sid, "restored", 3))[0]
    assert (back["status"], back["submission_version"]) == ("accepted", 4)
    row = only(client, teacher)
    assert (row["content"], row["version"], row["answer_sequence"]) == ("restored", 4, back["server_sequence"])


def test_needs_revision_is_stored_and_read_without_reopening_scored_work(
    client, educator_token_headers, student_token_headers
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    first = post(client, student, v3(aid, sid, "base"))[0]
    assert only(client, student)["grade_status"] == "pending"
    sent = grade(sid, 1, grade=55, score=55, feedback="Try again", gradeStatus="needs_revision")
    assert post(client, teacher, sent)[0]["submission_version"] == 2
    for who in (teacher, student):
        row = only(client, who)
        assert (row["grade"], row["grade_status"], row["version"]) == (55, "needs_revision", 2)
        # A grade changes the revision, not the answer it assessed.
        assert row["answer_sequence"] == first["server_sequence"]

    path = f"/assignments/{aid}/submissions/{sid}/grade"
    done = client.put(path, headers=teacher, json={"grade": 80, "version": 2})
    assert done.status_code == 200 and done.json()["grade_status"] == "graded"
    again = client.put(path, headers=teacher, json={"grade": 60, "version": 3, "grade_status": "needs_revision"})
    assert again.json()["grade_status"] == "needs_revision"
    assert post(client, teacher, grade(sid, 4, grade=70, gradeStatus="pending"))[0]["status"] == "accepted"
    assert only(client, teacher)["grade_status"] == "graded"
    assert post(client, teacher, grade(sid, 5, grade=70, gradeStatus="nonsense"))[0]["code"] == "invalid"
    # BR-4: the label alone does not let the student replace scored work.
    assert post(client, student, v3(aid, sid, "revised", 5))[0]["code"] == "graded"
    assert only(client, student)["content"] == "base"


@pytest.mark.parametrize("decision,expected", [
    ({}, (None, None, "pending")),
    ({"grade": 70, "feedback": "Reassessed", "grade_status": "needs_revision"}, (70, "Reassessed", "needs_revision")),
    ({"grade": 70}, (70, None, "graded")),
])
def test_replacing_a_graded_answer_drops_the_old_grade(
    client, educator_token_headers, student_token_headers, admin_token_headers, decision, expected
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    post(client, student, v3(aid, sid, "Original"))
    assert post(client, teacher, grade(sid, 1, grade=91, feedback="Based on original"))[0]["status"] == "accepted"
    candidate = v3(aid, sid, "Replacement", 2)
    assert post(client, student, candidate)[0]["code"] == "graded"

    resolved = client.post(f"/admin/conflicts/{sid}/resolve", headers=admin_token_headers, json={
        "strategy": "accept_client", "conflict_transaction_id": candidate["transaction_id"], **decision,
    })
    assert resolved.status_code == 200
    row = only(client, teacher)
    assert row["content"] == "Replacement" and row["version"] == 3
    assert (row["grade"], row["feedback"], row["grade_status"]) == expected
    # The first receipt belongs to the answer the reviewer replaced.
    assert row["answer_sequence"] == 0


def test_keeping_the_server_answer_keeps_its_grade(
    client, educator_token_headers, student_token_headers, admin_token_headers
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    first = post(client, student, v3(aid, sid, "Original"))[0]
    post(client, teacher, grade(sid, 1, grade=91, feedback="Good", gradeStatus="needs_revision"))
    candidate = v3(aid, sid, "Replacement", 2)
    post(client, student, candidate)
    kept = client.post(f"/admin/conflicts/{sid}/resolve", headers=admin_token_headers, json={
        "strategy": "keep_server", "conflict_transaction_id": candidate["transaction_id"],
    })
    assert kept.status_code == 200
    row = only(client, teacher)
    assert (row["content"], row["grade"], row["feedback"], row["grade_status"]) == (
        "Original", 91, "Good", "needs_revision")
    assert row["answer_sequence"] == first["server_sequence"]


def merged_answer(client, student, aid, sid):
    assert post(client, student, v3(aid, sid, "base"))[0]["status"] == "accepted"
    assert post(client, student, v3(aid, sid, "base\nremote", 1))[0]["status"] == "accepted"
    item = v3(aid, sid, "base\n10", 1)
    receipt = post(client, student, item)[0]
    assert receipt["submission_version"] == 3
    return item, receipt


def test_correction_derived_from_the_merged_transaction_keeps_remote_lines(
    client, educator_token_headers, student_token_headers
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    item, receipt = merged_answer(client, student, aid, sid)
    row = only(client, student)
    assert row["answer_sequence"] == receipt["server_sequence"]
    assert row["content"].splitlines() == ["base", "remote", "10"]

    fix = v3(aid, sid, "base\n100", 1)
    fix["schema_version"] = 4
    fix["payload"]["derived_from"] = item["transaction_id"]
    saved = post(client, student, fix)[0]
    assert (saved["status"], saved["submission_version"]) == ("accepted", 4)
    row = only(client, student)
    assert row["content"].splitlines() == ["base", "remote", "100"]
    assert row["answer_sequence"] == saved["server_sequence"] != receipt["server_sequence"]


@pytest.mark.parametrize("derived_from", [None, "unrelated"])
def test_correction_without_proof_goes_to_review_instead_of_keeping_both(
    client, educator_token_headers, student_token_headers, derived_from
):
    teacher, student = educator_token_headers, student_token_headers
    _, aid = author(client, teacher)
    sid = uuid4()
    merged_answer(client, student, aid, sid)
    fix = v3(aid, sid, "base\n100", 1)
    if derived_from:
        fix["payload"]["derived_from"] = str(uuid4())
    saved = post(client, student, fix)[0]
    assert (saved["status"], saved["code"]) == ("rejected", "version_conflict")
    assert only(client, student)["content"].splitlines() == ["base", "remote", "10"]


@pytest.mark.parametrize("base,server,client,expected", [
    ("base\n10", "base\nremote\n10\n", "base\n100", (True, "base\nremote\n100\n")),
    ("base\n10", "base\nremote\n10\n", "base", (True, "base\nremote\n")),
    ("base", "base\nremote\n", "base\nextra", (True, "base\nextra\nremote\n")),
    # The server also changed or repeated the replaced line, or lost it.
    ("a\n10", "a\n10\n10", "a\n100", (False, "")),
    ("a\nb", "a\n", "a", (False, "")),
    ("a\nb", "a\nremote\nb", "rewritten", (False, "")),
    ("a\nb", "b\na", "a\nc", (False, "")),
])
def test_merge_correction_applies_only_the_clients_edits(base, server, client, expected):
    assert merge_correction(base, server, client) == expected
