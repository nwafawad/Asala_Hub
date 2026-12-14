"""Regression checks for initial submission identity, conflict review and grade revisions."""

from uuid import UUID, uuid4

import pytest
from sqlmodel import Session

from app.models import Submission, SubmissionConflict, SyncStatus, TransactionLog
from app.services.submission_service import merge_submission_content
from test_sync_integrity import answer, author, post, tx


def v3(aid, sid, text, version=0):
    return {**answer(aid, sid, text, version=version, attachments=[]), "schema_version": 3}


def test_first_write_reviewed_edit_and_legacy_replay(client, student_token_headers, educator_token_headers):
    student = student_token_headers
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    unversioned = v3(aid, sid, "Missing")
    del unversioned["payload"]["version"]
    assert post(client, student, unversioned)[0]["code"] == "invalid"
    edit = v3(aid, sid, "Edit", 1)
    pending = post(client, student, edit)[0]
    assert pending["code"] == "missing_submission" and pending["retryable"]
    first = v3(aid, sid, "First")
    receipt = post(client, student, first)[0]
    assert receipt["submission_version"] == 1
    assert post(client, student, edit)[0]["submission_version"] == 2
    assert post(client, student, first)[0] == receipt
    # A queued v2 edit retains its previous meaning after upgrade.
    old = answer(aid, sid, "Legacy", version=2)
    assert post(client, student, old)[0]["submission_version"] == 3
    assert post(client, student, old)[0]["submission_version"] == 3


@pytest.mark.parametrize("strategy", ["keep_server", "accept_client"])
def test_rejected_replay_preserves_admin_decision(
    client, session, educator_token_headers, student_token_headers, admin_token_headers, strategy
):
    student, admin = student_token_headers, admin_token_headers
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    assert post(client, student, v3(aid, sid, "First"))[0]["status"] == "accepted"
    clash = v3(aid, sid, "Second")
    decision, replay = post(client, student, clash, clash)
    assert replay == decision
    assert decision["code"] == "version_conflict" and decision["server_content"] == "First"
    reviewed = client.get("/admin/conflicts", headers=admin).json()[0]
    assert reviewed["conflict_transaction_id"] == clash["transaction_id"]
    # The current server version is still 1. A reviewed edit must not
    # implicitly resolve the other device's pending candidate.
    later = v3(aid, sid, "Third", version=1)
    latest = post(client, student, later)[0]
    assert latest["code"] == "version_conflict" and latest["server_content"] == "First"
    assert latest["submission_version"] == 1
    assert client.get("/admin/conflicts", headers=admin).json()[0]["conflict_transaction_id"] == later["transaction_id"]
    path = f"/admin/conflicts/{sid}/resolve"
    for stale in (None, clash["transaction_id"]):
        result = client.post(path, headers=admin, json={"strategy": strategy, "conflict_transaction_id": stale})
        assert result.status_code == 409
    assert post(client, student, clash)[0] == decision
    resolved = client.post(path, headers=admin, json={
        "strategy": strategy, "conflict_transaction_id": later["transaction_id"], "resolution_note": "Checked",
    })
    assert resolved.status_code == 200
    expected = "Third" if strategy == "accept_client" else "First"
    assert resolved.json()["content"] == expected
    assert post(client, student, later, clash) == [latest, decision]
    changed = {**clash, "payload": {**clash["payload"], "content": "Different"}}
    assert post(client, student, changed)[0]["code"] == "identity"
    assert post(client, educator_token_headers, clash)[0]["code"] == "identity"
    assert post(client, student, {**clash, "entity_type": "module_progress"})[0]["code"] == "identity"
    assert client.get("/admin/conflicts", headers=admin).json() == []
    with Session(session.get_bind()) as check:
        row = check.get(Submission, sid)
        assert (row.content, row.version, row.resolution_note) == (expected, 2, "Checked")
        assert row.conflict_transaction_id is None
        for req in [clash, later]:
            tid = UUID(req["transaction_id"])
            assert check.get(TransactionLog, tid) is None
            assert check.get(SubmissionConflict, tid).payload == req["payload"]


def test_grade_revision_shared_between_rest_and_sync(client, educator_token_headers, student_token_headers):
    teacher = educator_token_headers
    cid, aid = author(client, teacher)
    sid = uuid4()
    post(client, student_token_headers, v3(aid, sid, "Work"))
    path = f"/assignments/{aid}/submissions/{sid}/grade"
    grade = tx("submission", sid, "GRADE_ASSIGNMENT", grade=85, version=1)
    ack = post(client, teacher, grade)[0]
    assert ack["submission_version"] == 2
    assert post(client, teacher, grade)[0] == ack
    assert client.put(path, headers=teacher, json={"grade": 65, "version": 1}).status_code == 409
    revised = client.put(path, headers=teacher, json={"grade": 75, "version": 2, "feedback": "Reviewed"})
    assert revised.status_code == 200 and revised.json()["version"] == 3
    old = tx("submission", sid, "GRADE_ASSIGNMENT", grade=90, version=2)
    assert post(client, teacher, old)[0]["code"] == "stale_grade"
    assert client.delete(f"/courses/{cid}", headers=teacher).status_code == 204
    assert client.put(path, headers=teacher, json={"grade": 65, "version": 3}).status_code == 404
    deleted = post(client, teacher, tx("submission", sid, "GRADE_ASSIGNMENT", grade=90, version=3))[0]
    assert deleted["code"] == "deleted_parent" and not deleted["retryable"]


@pytest.mark.parametrize("server,client", [
    ("Answer: 10", "Answer: 100"), ("100", "10"),
    ("a\nAnswer: 10", "a\nAnswer: 100\nx"), ("a\n10", "a\n100"),
])
def test_merge_requires_complete_line_boundaries(server, client):
    assert merge_submission_content(server, client) == (False, "")


def test_merge_retains_complete_line_extensions():
    longer = "a\nb\nb\n"
    assert merge_submission_content("a\nb", longer) == (True, longer)


def test_reviewed_edit_keeps_legacy_candidate(client, session, educator_token_headers, student_token_headers):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    post(client, student_token_headers, v3(aid, sid, "Original"))
    row = session.get(Submission, sid)
    row.sync_status = SyncStatus.conflict
    row.conflict_payload = {"content": "Earlier candidate"}
    session.commit()
    edit = v3(aid, sid, "New candidate", version=1)
    receipt = post(client, student_token_headers, edit)[0]
    assert receipt["code"] == "version_conflict" and receipt["server_content"] == "Original"
    with Session(session.get_bind()) as check:
        row = check.get(Submission, sid)
        assert row.conflict_payload == {"content": "Earlier candidate"}
        assert row.conflict_transaction_id is None
        assert check.get(SubmissionConflict, UUID(edit["transaction_id"])).payload == edit["payload"]


@pytest.mark.parametrize("next_text", ["base\nlocal\nnew", "base\nchanged", "base\nremote\nchanged"])
def test_followup_after_automatic_merge_preserves_remote_text(client, session, educator_token_headers,
                                                              student_token_headers, next_text):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    for text, version in [("base", 0), ("base\nremote", 1), ("base\nlocal", 1)]:
        reply = post(client, student_token_headers, v3(aid, sid, text, version))[0]
        assert reply["status"] == "accepted"
    assert reply["submission_version"] == 3
    assert "remote" in session.get(Submission, sid).content
    continuation = v3(aid, sid, next_text, version=3)
    saved = post(client, student_token_headers, continuation)[0]
    assert post(client, student_token_headers, continuation)[0] == saved
    canonical = session.get(Submission, sid).content
    if "remote" not in next_text:
        assert saved["code"] == "version_conflict"
        assert canonical.splitlines() == ["base", "remote", "local"]
        assert session.get(SubmissionConflict, UUID(continuation["transaction_id"])).payload["content"] == next_text
        return
    assert saved["status"] == "accepted" and saved["submission_version"] == 4
    assert canonical == next_text
    replacement = v3(aid, sid, "A rewritten answer", version=4)
    assert post(client, student_token_headers, replacement)[0]["submission_version"] == 5
    assert session.get(Submission, sid).content == "A rewritten answer"


def test_action_dispatch_rejects_mismatched_write(client, session, educator_token_headers, student_token_headers):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    item = v3(aid, sid, "Draft")
    result = post(client, student_token_headers, {**item, "action": "UPDATE_COURSE"})[0]
    assert result["code"] == "unsupported_action" and not result["retryable"]
    assert not session.get(Submission, sid)
    assert post(client, student_token_headers, item)[0]["status"] == "accepted"
    wrong = {**v3(aid, sid, "Wrong", version=1), "payload": {"grade": 85, "version": 1}}
    assert post(client, educator_token_headers, wrong)[0]["code"] == "unsupported_action"
    assert session.get(Submission, sid).grade is None


@pytest.mark.parametrize("schema", [1, 2])
def test_legacy_browser_queue_preserves_competing_first_answer(
    client, session, educator_token_headers, student_token_headers, schema
):
    _, aid = author(client, educator_token_headers)
    sid = uuid4()
    item = {**answer(aid, sid, "First", attachments=[]), "schema_version": schema}
    other = {**answer(aid, sid, "Second", attachments=[]), "schema_version": schema}
    assert post(client, student_token_headers, item)[0]["submission_version"] == 1
    rejected = post(client, student_token_headers, other)[0]
    assert rejected["code"] == "version_conflict"
    assert post(client, student_token_headers, other)[0] == rejected
    assert session.get(Submission, sid).content == "First"
    assert session.get(SubmissionConflict, UUID(other["transaction_id"])).payload["content"] == "Second"
