"""An original upload, range and audio variant must all use the same enrollment."""

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import DomainException, domain_exception_handler
from app.models import Cohort, CohortCourse, CohortMember, ContentType, Course, Module
from app.routers.media import register_media


def media_app(session, tmp_path, monkeypatch, mode):
    # Media routes are chosen once, when app.main starts.
    monkeypatch.setattr(settings, "COHORT_MODE", mode)
    monkeypatch.setattr(settings, "MEDIA_UPLOAD_DIR", str(tmp_path))
    app = FastAPI()
    app.add_exception_handler(DomainException, domain_exception_handler)
    app.dependency_overrides[get_session] = lambda: session
    register_media(app)
    return app


@pytest.mark.parametrize("mode", ["off", "prepare"])
def test_existing_upload_mount(session, tmp_path, monkeypatch, mode):
    (tmp_path / "existing.mp3").write_bytes(b"legacy")
    with TestClient(media_app(session, tmp_path, monkeypatch, mode)) as client:
        response = client.get("/uploads/existing.mp3")
        assert response.status_code == 200 and response.content == b"legacy"


def test_only_current_members_and_owner_can_read_module_files(
    session, tmp_path, monkeypatch, test_student, test_educator, educator_token_headers, student_token_headers,
):
    app = media_app(session, tmp_path, monkeypatch, "enforce")
    course = Course(title="Math", educator_id=test_educator.id, description="")
    module = Module(course_id=course.id, title="Lesson", content_type=ContentType.video, content="", order_index=1)
    cohort = Cohort(name="Year One", code="Y1", term="2026", status="active")
    link = CohortCourse(course_id=course.id, cohort_id=cohort.id)
    member = CohortMember(student_id=test_student.id, cohort_id=cohort.id)
    session.add_all([course, module, cohort, link])
    session.commit()
    folder = tmp_path / "modules" / str(module.id)
    folder.mkdir(parents=True)
    (folder / "original.mp4").write_bytes(b"video")
    (folder / "audio.mp3").write_bytes(b"audio")
    (folder / "notes.mp3").write_bytes(b"private")
    (folder / "original.html").write_bytes(b"unsafe")
    (folder / "original.mov").symlink_to(folder / "notes.mp3")
    base = f"/uploads/modules/{module.id}"
    video = base + "/original.mp4"
    audio = base + "/audio.mp3"
    owner, student = educator_token_headers, student_token_headers
    with TestClient(app) as client:
        assert client.get(video).status_code == 401
        assert client.get(video, headers=student).status_code in (403, 404)
        assert client.get(video, headers=owner).content == b"video"
        session.add(member)
        session.commit()
        response = client.get(video, headers={**student, "Range": "bytes=1-2"})
        assert response.status_code == 206 and response.content == b"id"
        assert "no-store" in response.headers["Cache-Control"]
        assert client.get(audio, headers=student).content == b"audio"
        assert client.head(audio, headers=student).status_code == 200
        for suffix in ("/original.mov", "/notes.mp3", "/original.mkv", "/original.html/extra"):
            assert client.get(base + suffix, headers=student).status_code == 404
        response = client.get(base + "/original.html", headers=student)
        assert response.headers["Content-Disposition"] == "attachment"
        assert response.headers["Content-Type"] == "application/octet-stream"
        link.enabled = False
        session.commit()
        assert client.get(audio, headers=student).status_code in (403, 404)
        assert client.head(video, headers=student).status_code in (403, 404)
        course.is_deleted = True
        session.commit()
        assert client.get(audio, headers=owner).status_code == 404
