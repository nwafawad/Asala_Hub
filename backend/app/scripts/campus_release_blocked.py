"""List campus relay rows blocked by the cloud, and release reviewed ones.

    python -m app.scripts.campus_release_blocked                # list only
    python -m app.scripts.campus_release_blocked ID [ID ...]    # release these rows
"""

import sys
import uuid

from sqlmodel import Session

from app.core.config import settings
from app.core.database import engine
from app.services import campus_sync_service as relay


def main(argv: list[str]) -> int:
    if not settings.CAMPUS_MODE:
        raise SystemExit("This command requires a campus database.")
    with Session(engine) as session:
        if not argv:
            for row in relay.list_blocked_logs(session):
                print(row.id, row.entity_type, row.action, row.entity_id, row.user_id,
                      row.server_sequence, row.applied_version, row.relay_blocked_at)
            return 0
        released = relay.release_blocked_logs(session, [uuid.UUID(arg) for arg in argv])
        print(f"Released {released} of {len(argv)} rows")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
