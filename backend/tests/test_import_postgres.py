"""Verify matching concurrent uploads converge after PostgreSQL commit."""
from concurrent.futures import ThreadPoolExecutor
import os
import secrets
from threading import Barrier
from uuid import uuid4

import pytest
from sqlmodel import Session, select

from app.models import User, UserRole
from app.models.audit import AdminAuditEvent, ImportReceipt
from app.services.admin_accounts import bulk_import_users_by_admin
from test_sync_postgres import pg  # noqa: F401


@pytest.mark.skipif(not os.getenv("ASALA_TEST_POSTGRES_URL"), reason="Needs disposable PostgreSQL")
def test_concurrent_import_retries_share_result_and_skip_invalid_row(pg):
    actor = uuid4()
    with Session(pg) as session:
        session.add(User(id=actor, role=UserRole.admin, full_name="Admin",
                         email="admin@example.org", password_hash="disabled"))
        session.commit()
    key = secrets.token_hex(32)
    barrier = Barrier(2)
    data = b"full_name,email\nValid User,good@example.org\nInvalid\x00 Name,broken@example.org\n"

    def upload():
        with Session(pg) as session:
            admin = session.get(User, actor)
            barrier.wait(timeout=5)
            return bulk_import_users_by_admin(session, data, admin, key)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = [pool.submit(upload) for _ in range(2)]
        result = first.result(timeout=15)
        assert result == second.result(timeout=15)
    assert (result.success_count, result.skipped_count) == (1, 1)
    with Session(pg) as session:
        assert session.exec(select(ImportReceipt.id)).one() == result.import_id
        assert session.exec(select(AdminAuditEvent.actor_id)).one() == actor
