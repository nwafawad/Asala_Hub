"""
Backup Health & Stale Alert Test Suite.

Tests /healthz endpoint backup status monitoring, missing status file handling,
fresh backup status (<24h), and stale backup alert logging (>24h).
"""

import json
import os
import tempfile
import subprocess
from pathlib import Path

import pytest
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

from app.core.config import settings
from app.models import BackupStatus, get_naive_utc_now


@pytest.fixture(autouse=True)
def file_status(monkeypatch):
    monkeypatch.setattr(settings, "BACKUP_STATUS_SOURCE", "file")



def test_healthz_missing_backup(client: TestClient, monkeypatch):
    """Test /healthz response when backup metadata file does not exist."""
    monkeypatch.setattr(settings, "BACKUP_STATUS_FILE", "/tmp/non_existent_backup_status_12345.json")

    res = client.get("/healthz")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["database"] == "connected"
    assert data["last_backup"]["status"] == "missing"
    assert data["last_backup"]["stale"] is True


def test_healthz_fresh_backup(client: TestClient, monkeypatch):
    """Test /healthz response when a fresh backup (<24h old) exists."""
    with tempfile.NamedTemporaryFile(mode="w+", suffix=".json", delete=False) as tmp:
        fresh_time = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
        json.dump({"status": "success", "timestamp": fresh_time, "size_bytes": 2048}, tmp)
        tmp_path = tmp.name

    try:
        monkeypatch.setattr(settings, "BACKUP_STATUS_FILE", tmp_path)
        res = client.get("/healthz")
        assert res.status_code == 200
        data = res.json()
        assert data["status"] == "ok"
        assert data["database"] == "connected"
        assert data["last_backup"]["status"] == "ok"
        assert data["last_backup"]["stale"] is False
        assert 1.5 <= data["last_backup"]["age_hours"] <= 2.5
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def test_healthz_stale_backup_alert(client: TestClient, monkeypatch, caplog):
    """Test /healthz response and log warning alert when backup is stale (>24h old)."""
    with tempfile.NamedTemporaryFile(mode="w+", suffix=".json", delete=False) as tmp:
        stale_time = (datetime.now(timezone.utc) - timedelta(hours=30)).isoformat()
        json.dump({"status": "success", "timestamp": stale_time, "size_bytes": 4096}, tmp)
        tmp_path = tmp.name

    try:
        monkeypatch.setattr(settings, "BACKUP_STATUS_FILE", tmp_path)
        res = client.get("/healthz")
        assert res.status_code == 200
        data = res.json()
        assert data["status"] == "ok"
        assert data["last_backup"]["status"] == "stale"
        assert data["last_backup"]["stale"] is True
        assert data["last_backup"]["age_hours"] >= 29.0

        # Verify stale log alert
        assert "HEALTH ALERT: Database backup is stale!" in caplog.text
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

@pytest.mark.parametrize("status,size,hours,expected", [
    ("failed", 2048, 1, "failed"),
    ("success", 0, 1, "invalid"),
    ("success", 2048, -1, "invalid"),
    ("success", 2048, 24.001, "stale"),
])
def test_unhealthy_backup(client, monkeypatch, tmp_path, status, size, hours, expected):
    path = tmp_path / "status.json"
    stamp = datetime.now(timezone.utc) - timedelta(hours=hours)
    path.write_text(json.dumps(dict(status=status, timestamp=stamp.isoformat(), size_bytes=size)))
    monkeypatch.setattr(settings, "BACKUP_STATUS_FILE", str(path))
    result = client.get("/healthz").json()["last_backup"]
    assert result["status"] == expected
    assert result["stale"] is True


def test_failed_dump_cannot_publish_success(tmp_path):
    script = Path(__file__).resolve().parents[2] / "scripts/backup.sh"
    stub = tmp_path / "pg_dump"
    stub.write_text("#!/bin/sh\necho partial\nexit 1\n")
    stub.chmod(0o700)
    env = dict(os.environ, PATH=str(tmp_path) + os.pathsep + os.environ["PATH"], BACKUP_DIR=str(tmp_path))
    result = subprocess.run(["sh", str(script)], env=env, capture_output=True)
    assert result.returncode != 0
    assert json.loads((tmp_path / "last_backup_status.json").read_text())["status"] == "failed"
    assert not list(tmp_path.glob("*.gz"))


def test_external_receipts_replace_file_checks(client, session, monkeypatch):
    monkeypatch.setattr(settings, "BACKUP_STATUS_SOURCE", "database")

    def check():
        return client.get("/healthz").json()["last_backup"]

    assert check()["status"] == "unverified"
    receipt = BackupStatus(completed_at=get_naive_utc_now(), success=True, size_bytes=2048)
    session.add(receipt)
    session.commit()
    assert check()["status"] == "ok"
    receipt.completed_at -= timedelta(days=2)
    session.commit()
    assert check()["stale"] is True
    receipt.success = False
    session.commit()
    assert check()["status"] == "failed"
